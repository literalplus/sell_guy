import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import App from './App';
import { createInitialState, loadState, updateState } from './store';
import type { Product } from './types';

const mocks = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
  }
  return {
    ApiError,
    api: {
      runtimeConfig: vi.fn(),
      products: vi.fn(),
      createProduct: vi.fn(),
      updateProduct: vi.fn(),
      reorderProducts: vi.fn(),
      submitInvoice: vi.fn(),
    },
    manager: {
      events: { addUserLoaded: vi.fn(), addUserUnloaded: vi.fn(), removeUserLoaded: vi.fn(), removeUserUnloaded: vi.fn() },
      signinRedirect: vi.fn(),
      signoutRedirect: vi.fn(),
    },
  };
});

vi.mock('./api', () => ({ api: mocks.api, ApiError: mocks.ApiError }));
vi.mock('./auth', () => ({
  createUserManager: () => mocks.manager,
  callbackOrStoredUser: async () => ({ access_token: 'token', profile: { email: 'operator@example.test' } }),
  isAuthenticated: (user: unknown) => Boolean(user),
  accessTokenFor: async () => 'token',
  startOidcStateCleanup: () => () => undefined,
  tryRefreshSession: async () => null,
}));

const drink: Product = { id: 1, name: 'Drink', display_name: null, price_cents: 500, position: 0, color: 'olive', enabled: true };

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.api.runtimeConfig.mockResolvedValue({});
  mocks.api.products.mockResolvedValue([drink]);
  mocks.api.reorderProducts.mockResolvedValue(undefined);
  await updateState(() => createInitialState());
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('adds a created product to checkout and includes it when reordering', async () => {
  const newProduct: Product = { id: 2, name: 'Tea', display_name: null, price_cents: 300, position: 14, color: 'olive', enabled: true };
  mocks.api.createProduct.mockResolvedValue(newProduct);
  render(<App />);
  await screen.findByRole('button', { name: /Drink/ });
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tea' } });
  fireEvent.change(screen.getByLabelText('Price (EUR)'), { target: { value: '3,00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create product' }));
  await waitFor(() => expect(mocks.api.createProduct).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: /Checkout/ }));
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = await screen.findByRole('button', { name: /Tea/ });
  expect(source.classList.contains('product-tile-reordering')).toBe(false);

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  expect(source.classList.contains('product-tile-reordering')).toBe(true);
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source);
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination);
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1]));
  expect((await loadState()).active_cart.lines).toHaveLength(0);
});

it('records at most one donation when Passt scho is double-clicked', async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Drink/ }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Verwerfen' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText(/Amount received/), { target: { value: '10,00' } });
  const donationButton = screen.getByRole('button', { name: /Passt scho/ });
  act(() => {
    fireEvent.click(donationButton);
    fireEvent.click(donationButton);
  });
  await waitFor(async () => expect((await loadState()).active_cart.lines.filter(line => line.kind === 'donation')).toHaveLength(1));
  expect((await loadState()).cash_balance_cents).toBe(1000);
});

it('keeps reorder mode available if a touch gesture is cancelled by the browser', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerCancel(source, { pointerId: 1 });
  expect(source.classList.contains('product-tile-reordering')).toBe(true);
  fireEvent.pointerDown(destination, { button: 0, pointerId: 2 });
  fireEvent.pointerUp(destination, { pointerId: 2 });
  fireEvent.click(destination);
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1]));
  expect((await loadState()).active_cart.lines).toHaveLength(0);
});
