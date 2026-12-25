import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { addProductToCart, createInitialState, discardActiveCart, donateChange, loadState, queueActiveCart, recordDrawerChange, updateState } from './store';
import type { Product } from './types';

beforeEach(() => {
  vi.stubGlobal('crypto', { ...crypto, randomUUID: () => `${Math.random()}` });
});

describe('browser persistence and drawer reversals', () => {
  it('recovers persisted state without applying drawer effects again', async () => {
    const initial = await loadState();
    expect((await loadState()).active_cart.cart_uuid).toBe(initial.active_cart.cart_uuid);
    await updateState(state => recordDrawerChange({ ...state, active_cart: { ...state.active_cart, lines: [{ id: 'line', kind: 'product', product_id: 1, description: 'Drink', unit_amount_cents: 500, quantity: 1, line_total_cents: 500 }] } }, 500, 'sale', 'operator@example.test', initial.active_cart.cart_uuid));
    const recovered = await loadState();
    expect(recovered.cash_balance_cents).toBe(500);
    expect(recovered.ledger).toHaveLength(1);
    expect(recovered.active_cart.lines).toHaveLength(1);

    await Promise.all([
      updateState(current => recordDrawerChange(current, 100, 'manual_set', null)),
      updateState(current => recordDrawerChange(current, 100, 'manual_set', null)),
    ]);
    const afterConcurrentChanges = await loadState();
    expect(afterConcurrentChanges.cash_balance_cents).toBe(700);
    expect(afterConcurrentChanges.ledger).toHaveLength(3);
  });

  it('records an exact cart reversal after a manual drawer adjustment', () => {
    let state = createInitialState();
    const cartUuid = state.active_cart.cart_uuid;
    state = { ...state, active_cart: { ...state.active_cart, lines: [{ id: 'line', kind: 'product', product_id: 1, description: 'Drink', unit_amount_cents: 500, quantity: 1, line_total_cents: 500 }] } };
    state = recordDrawerChange(state, 500, 'sale', null, cartUuid);
    state = recordDrawerChange(state, -500, 'manual_set', null);
    state = discardActiveCart(state, null);
    expect(state.cash_balance_cents).toBe(-500);
    expect(state.ledger.map(entry => entry.delta_cents)).toEqual([500, -500, -500]);
    expect(state.ledger.at(-1)?.resulting_balance_cents).toBe(-500);
    expect(state.active_cart.lines).toHaveLength(0);
  });

  it('moves the exact cart snapshot into the pending queue before a fresh cart starts', () => {
    const state = createInitialState();
    const cartUuid = state.active_cart.cart_uuid;
    const withLine = { ...state, active_cart: { ...state.active_cart, lines: [{ id: 'ui-only', kind: 'donation' as const, product_id: null, description: 'Spende', unit_amount_cents: 200, quantity: 1, line_total_cents: 200 }] } };
    const queued = queueActiveCart(withLine, '2026-11-05T12:00:00.000Z');
    expect(queued.pending[0].snapshot.cart_uuid).toBe(cartUuid);
    expect(queued.pending[0].snapshot.lines[0]).not.toHaveProperty('id');
    expect(queued.pending[0].snapshot.cash_amount_due_cents).toBe(200);
    expect(queued.active_cart.cart_uuid).not.toBe(cartUuid);
    expect(queued.active_cart.lines).toHaveLength(0);
  });

  it('keeps price snapshots and drawer deltas consistent when a product price changes', () => {
    const product: Product = { id: 1, name: 'Drink', display_name: null, price_cents: 500, position: 0, color: 'olive', enabled: true, revision: 0 };
    let state = addProductToCart(createInitialState(), product, null);
    state = addProductToCart(state, { ...product, price_cents: 700 }, null);
    state = addProductToCart(state, { ...product, price_cents: 700 }, null);
    expect(state.active_cart.lines.map(line => [line.unit_amount_cents, line.quantity])).toEqual([[500, 1], [700, 2]]);
    expect(state.cash_balance_cents).toBe(1900);
    expect(discardActiveCart(state, null).cash_balance_cents).toBe(0);
  });

  it('prevents duplicate change donations in concurrent transactions', async () => {
    const product: Product = { id: 1, name: 'Drink', display_name: null, price_cents: 500, position: 0, color: 'olive', enabled: true, revision: 0 };
    const initial = await updateState(() => addProductToCart(createInitialState(), product, null));
    const cartUuid = initial.active_cart.cart_uuid;
    const attempts = await Promise.allSettled([
      updateState(current => donateChange(current, cartUuid, 1000, 500, null)),
      updateState(current => donateChange(current, cartUuid, 1000, 500, null)),
    ]);
    expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const recovered = await loadState();
    expect(recovered.cash_balance_cents).toBe(1000);
    expect(recovered.active_cart.lines.filter(line => line.kind === 'donation')).toHaveLength(1);
    expect(discardActiveCart(recovered, null).cash_balance_cents).toBe(0);
  });

  it('rejects a stale change donation if the cart has been replaced', () => {
    const state = createInitialState();
    expect(() => donateChange(state, 'old-cart', 1000, 0, null)).toThrow(/sale changed/i);
  });
});
