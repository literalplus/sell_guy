import { describe, expect, it } from 'vitest';
import { changeDue, parseCurrencyToCents, todayTakings, totals } from './money';

describe('currency input and checkout arithmetic', () => {
  it.each([['12.34', 1234], ['12,34', 1234], ['12', 1200], ['0,05', 5]])('parses %s exactly', (input, expected) => {
    expect(parseCurrencyToCents(input)).toBe(expected);
  });

  it.each(['', '0', '-1', '1.234', '1,2,3', '1 000', '1,000'])('rejects invalid amount %s', input => {
    expect(parseCurrencyToCents(input)).toBeNull();
  });

  it('includes donations in cash due and change, but not the invoice total', () => {
    const result = totals([
      { kind: 'product', unit_amount_cents: 1000, quantity: 1 },
      { kind: 'donation', unit_amount_cents: 200, quantity: 1 },
    ]);
    expect(result).toEqual({ chargeable: 1000, donations: 200, due: 1200 });
    expect(changeDue(2000, result.due)).toBe(800);
  });

  it('calculates local today net takings including reversals and withdrawals but excluding balance settings', () => {
    const now = new Date(2026, 11, 25, 12, 0);
    const entries = [
      { created_at: new Date(2026, 11, 25, 9).toISOString(), delta_cents: 1000, reason: 'sale' },
      { created_at: new Date(2026, 11, 25, 10).toISOString(), delta_cents: 200, reason: 'donation' },
      { created_at: new Date(2026, 11, 25, 11).toISOString(), delta_cents: -100, reason: 'manual_subtract' },
      { created_at: new Date(2026, 11, 25, 11, 30).toISOString(), delta_cents: -300, reason: 'reversal' },
      { created_at: new Date(2026, 11, 25, 11, 45).toISOString(), delta_cents: 9000, reason: 'manual_set' },
      { created_at: new Date(2026, 11, 24, 23, 59).toISOString(), delta_cents: 5000, reason: 'sale' },
    ] as never;
    expect(todayTakings(entries, now)).toBe(800);
  });
});
