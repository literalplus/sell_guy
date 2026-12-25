import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    refreshSession: vi.fn(),
  };
});

vi.mock('./api', () => ({ api: mocks.api, ApiError: mocks.ApiError }));
vi.mock('./auth', () => ({
  createUserManager: () => mocks.manager,
  callbackOrStoredUser: async () => ({ access_token: 'token', profile: { email: 'operator@example.test' } }),
  isAuthenticated: (user: unknown) => Boolean(user),
  accessTokenFor: async () => 'token',
  startOidcStateCleanup: () => () => undefined,
  tryRefreshSession: (...args: unknown[]) => mocks.refreshSession(...args),
}));

const drink: Product = { id: 1, name: 'Drink', display_name: null, price_cents: 500, position: 0, color: 'olive', enabled: true, revision: 0 };

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.api.runtimeConfig.mockResolvedValue({});
  mocks.api.products.mockResolvedValue([drink]);
  mocks.api.reorderProducts.mockResolvedValue(undefined);
  mocks.refreshSession.mockResolvedValue(null);
  await updateState(() => createInitialState());
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

it('adds a created product to checkout and includes it when reordering', async () => {
  const newProduct: Product = { id: 2, name: 'Tea', display_name: null, price_cents: 300, position: 14, color: 'olive', enabled: true, revision: 0 };
  mocks.api.products.mockResolvedValueOnce([drink]).mockResolvedValue([drink, newProduct]);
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
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [{ id: 1, position: 0 }, { id: 2, position: 14 }]));
  expect((await loadState()).active_cart.lines).toHaveLength(0);
});

it('does not let an in-flight catalog read replace a newly created product', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', price_cents: 300, position: 1 };
  let finishInitialRead!: (items: Product[]) => void;
  mocks.api.products
    .mockImplementationOnce(() => new Promise<Product[]>(resolve => { finishInitialRead = resolve; }))
    .mockResolvedValue([drink, tea]);
  mocks.api.createProduct.mockResolvedValue(tea);

  render(<App />);
  await screen.findByRole('button', { name: /Refresh session/ });
  await waitFor(() => expect(mocks.api.products).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  await waitFor(() => expect(mocks.api.products).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tea' } });
  fireEvent.change(screen.getByLabelText('Price (EUR)'), { target: { value: '3,00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create product' }));
  await screen.findByRole('row', { name: /Tea/ });
  fireEvent.click(screen.getByRole('button', { name: /Checkout/ }));
  expect(await screen.findByRole('button', { name: /Tea/ })).toBeTruthy();
  await act(async () => { finishInitialRead([drink]); });
  expect(await screen.findByRole('button', { name: /Tea/ })).toBeTruthy();
  expect(mocks.api.products.mock.calls.length).toBeGreaterThanOrEqual(2);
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

it('reorders products with desktop drag and drop', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  const dataTransfer = { effectAllowed: '', setData: vi.fn() };

  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragOver(destination, { dataTransfer });
  fireEvent.drop(destination, { dataTransfer });

  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [
    { id: 1, position: 0 }, { id: 2, position: 1 },
  ]));
  expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', '1');
});

it('shows mobile hold progress while waiting to reorder', async () => {
  render(<App />);
  const product = await screen.findByRole('button', { name: /Drink/ });
  const touch = { identifier: 5, clientX: 10, clientY: 10, target: product };
  vi.useFakeTimers();

  fireEvent.touchStart(product, { touches: [touch], changedTouches: [touch] });
  act(() => vi.advanceTimersByTime(3500));
  const progress = screen.getByRole('progressbar', { name: 'Hold to reorder Drink' });
  expect(Number(progress.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(45);
  expect(Number(progress.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(55);
  expect(parseFloat((progress as HTMLElement).style.width)).toBeGreaterThanOrEqual(45);
  expect(parseFloat((progress as HTMLElement).style.width)).toBeLessThanOrEqual(55);

  act(() => vi.advanceTimersByTime(3500));
  expect(product.classList.contains('product-tile-reordering')).toBe(true);
  vi.useRealTimers();
});

it('refreshes products from the catalog on demand', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink]);
  render(<App />);
  await screen.findByRole('button', { name: /Drink/ });
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  await waitFor(() => expect(mocks.api.products).toHaveBeenCalledTimes(2));
  mocks.api.products.mockResolvedValue([drink, tea]);

  fireEvent.click(screen.getByRole('button', { name: 'Refresh products' }));
  expect(await screen.findByText('Tea')).toBeTruthy();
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
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [{ id: 1, position: 0 }, { id: 2, position: 1 }]));
  expect((await loadState()).active_cart.lines).toHaveLength(0);
});

it('continues the original touch drag after a long hold, while allowing ordinary scrolling', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId = 1;
    pointerType = 'touch';
  });
  vi.stubGlobal('Touch', class {});
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });
  const touch = (x: number) => ({ identifier: 5, clientX: x, clientY: 10, target: source });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1, pointerType: 'touch' });
  fireEvent.touchStart(source, { touches: [touch(10)], changedTouches: [touch(10)] });
  const scrollingMove = createEvent.touchMove(source, { touches: [touch(30)], changedTouches: [touch(30)], cancelable: true });
  fireEvent(source, scrollingMove);
  expect(scrollingMove.defaultPrevented).toBe(false);
  act(() => vi.advanceTimersByTime(7000));
  expect(source.classList.contains('product-tile-reordering')).toBe(false);
  fireEvent.touchEnd(source, { touches: [], changedTouches: [touch(30)] });

  fireEvent.touchStart(source, { touches: [touch(10)], changedTouches: [touch(10)] });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerCancel(source, { pointerId: 1, pointerType: 'touch' });
  const draggingMove = createEvent.touchMove(source, { touches: [touch(30)], changedTouches: [touch(30)], cancelable: true });
  fireEvent(source, draggingMove);
  expect(draggingMove.defaultPrevented).toBe(true);
  fireEvent.touchEnd(source, { touches: [], changedTouches: [touch(30)], cancelable: true });
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [{ id: 1, position: 0 }, { id: 2, position: 1 }]));
  expect((await loadState()).active_cart.lines).toHaveLength(0);
  Reflect.deleteProperty(document, 'elementFromPoint');
});

it.each([
  [false, false], [false, true], [true, false], [true, true],
])('accepts a new touch sale after reordering (synthetic click: %s, same product: %s)', async (syntheticClick, sameProduct) => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });
  const touch = (target: HTMLElement, x: number) => ({ identifier: 5, clientX: x, clientY: 10, target });

  vi.useFakeTimers();
  fireEvent.touchStart(source, { touches: [touch(source, 10)], changedTouches: [touch(source, 10)] });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.touchMove(source, { touches: [touch(source, 30)], changedTouches: [touch(source, 30)], cancelable: true });
  fireEvent.touchEnd(source, { touches: [], changedTouches: [touch(source, 30)], cancelable: true });
  if (syntheticClick) fireEvent.click(source, { detail: 1 });
  const nextProduct = sameProduct ? source : destination;
  fireEvent.touchStart(nextProduct, { touches: [touch(nextProduct, 30)], changedTouches: [touch(nextProduct, 30)] });
  fireEvent.touchEnd(nextProduct, { touches: [], changedTouches: [touch(nextProduct, 30)], cancelable: true });
  fireEvent.click(nextProduct, { detail: 1 });
  vi.useRealTimers();

  await waitFor(async () => expect((await loadState()).active_cart.lines.map(line => line.product_id)).toEqual([sameProduct ? 1 : 2]));
  expect((await loadState()).cash_balance_cents).toBe(500);
});

it('accepts keyboard activation immediately after touch reordering', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });
  const touch = (x: number) => ({ identifier: 5, clientX: x, clientY: 10, target: source });
  vi.useFakeTimers();
  fireEvent.touchStart(source, { touches: [touch(10)], changedTouches: [touch(10)] });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.touchMove(source, { touches: [touch(30)], changedTouches: [touch(30)], cancelable: true });
  fireEvent.touchEnd(source, { touches: [], changedTouches: [touch(30)], cancelable: true });
  fireEvent.click(destination, { detail: 0 });
  vi.useRealTimers();
  await waitFor(async () => expect((await loadState()).active_cart.lines.map(line => line.product_id)).toEqual([2]));
});

it('uses the saved product order as the baseline for the next drag', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  const water: Product = { ...drink, id: 3, name: 'Water', position: 2 };
  const editedDrink = { ...drink, position: 4, price_cents: 700, revision: 1 };
  let serverCatalog = [drink, tea, water];
  mocks.api.products.mockImplementation(async () => [...serverCatalog]);
  mocks.api.updateProduct.mockImplementation(async () => {
    serverCatalog = [tea, water, editedDrink];
    return editedDrink;
  });
  render(<App />);
  await screen.findByRole('button', { name: /Drink/ });
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  fireEvent.click(within(screen.getByRole('row', { name: /Drink/ })).getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Order'), { target: { value: '4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.api.updateProduct).toHaveBeenCalledOnce());
  await screen.findByRole('button', { name: 'Create product' });
  fireEvent.click(screen.getByRole('button', { name: /Checkout/ }));
  const source = await screen.findByRole('button', { name: /Tea/ });
  const destination = screen.getByRole('button', { name: /Drink/ });
  expect(destination.textContent).toContain('5,00');

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source);
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination);
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [3, 1, 2], [
    { id: 2, position: 1 }, { id: 3, position: 2 }, { id: 1, position: 4 },
  ]));
});

it('restores the original positions after dragging away and back', async () => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  mocks.api.products.mockResolvedValue([originalDrink, tea]);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 10 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  expect(mocks.api.reorderProducts).not.toHaveBeenCalled();

  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination, { detail: 1 });
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [
    { id: 1, position: 7 }, { id: 2, position: 20 },
  ]));
});

it('uses original positions for a product edit after a no-op drag', async () => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  mocks.api.products.mockResolvedValueOnce([originalDrink, tea]).mockImplementationOnce(() => new Promise<Product[]>(() => undefined));
  mocks.api.updateProduct.mockResolvedValue(originalDrink);
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });
  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 10 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  vi.useRealTimers();
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  fireEvent.click(within(screen.getByRole('row', { name: /Drink/ })).getByRole('button', { name: 'Edit' }));
  expect((screen.getByLabelText('Order') as HTMLInputElement).value).toBe('7');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.api.updateProduct).toHaveBeenCalledWith('token', 1, expect.objectContaining({ position: 7 }), 7, 0));
});

it.each([false, true])('retries a stale session-refresh catalog response (response after save: %s)', async responseAfterSave => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  const original = [originalDrink, tea];
  const latest = [{ ...tea, position: 0 }, { ...originalDrink, position: 1, price_cents: 700 }];
  let finishFetch!: (products: Product[]) => void;
  let finishSave!: () => void;
  mocks.api.products.mockResolvedValue(latest).mockResolvedValueOnce(original).mockImplementationOnce(() => new Promise<Product[]>(resolve => { finishFetch = resolve; }));
  mocks.api.reorderProducts.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
  mocks.refreshSession.mockResolvedValue({ access_token: 'fresh-token', profile: { email: 'operator@example.test' } });
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });

  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: /Refresh session/ }));
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(2);
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination, { detail: 1 });
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.reorderProducts).toHaveBeenCalledOnce();

  if (!responseAfterSave) await act(async () => { finishFetch(original); await Promise.resolve(); });
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(['2', '1']);
  await act(async () => { finishSave(); await Promise.resolve(); });
  if (responseAfterSave) await act(async () => { finishFetch(original); await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(3);
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(['2', '1']);
  expect(source.textContent).toContain('7,00');

  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenNthCalledWith(2, 'token', [1, 2], [
    { id: 2, position: 0 }, { id: 1, position: 1 },
  ]));
});

it('retries a catalog response that arrives during an active drag', async () => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  const original = [originalDrink, tea];
  let finishFetch!: (products: Product[]) => void;
  mocks.api.products.mockResolvedValue([{ ...tea, position: 0 }, { ...originalDrink, position: 1, price_cents: 700 }]).mockResolvedValueOnce(original).mockImplementationOnce(() => new Promise<Product[]>(resolve => { finishFetch = resolve; }));
  mocks.refreshSession.mockResolvedValue({ access_token: 'fresh-token', profile: { email: 'operator@example.test' } });
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: /Refresh session/ }));
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(2);
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 10 });
  await act(async () => { finishFetch(original); await Promise.resolve(); });
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(['2', '1']);
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  vi.useRealTimers();
  await waitFor(() => expect(mocks.api.reorderProducts).toHaveBeenCalledWith('token', [2, 1], [
    { id: 1, position: 7 }, { id: 2, position: 20 },
  ]));
  await waitFor(() => expect(document.querySelector('[data-product-id="1"]')?.textContent).toContain('7,00'));
  expect(mocks.api.products).toHaveBeenCalledTimes(3);
});

it.each(['saved', 'cancelled', 'unchanged', 'failed'] as const)('refreshes the catalog after a %s reorder', async outcome => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  const original = [originalDrink, tea];
  const latest = outcome === 'saved'
    ? [{ ...tea, position: 0 }, { ...originalDrink, position: 1, price_cents: 700 }]
    : [{ ...originalDrink, price_cents: 700 }, tea];
  mocks.api.products.mockResolvedValue(latest).mockResolvedValueOnce(original);
  mocks.refreshSession.mockResolvedValue({ access_token: 'fresh-token', profile: { email: 'operator@example.test' } });
  if (outcome === 'failed') mocks.api.reorderProducts.mockRejectedValueOnce(new mocks.ApiError(409, 'product order changed elsewhere'));
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  if (outcome === 'saved') {
    fireEvent.click(source);
    await waitFor(async () => expect((await loadState()).active_cart.lines).toHaveLength(1));
  }
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(destination) });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.click(screen.getByRole('button', { name: /Refresh session/ }));
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(1);
  if (outcome === 'cancelled') {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reorder' }));
  } else if (outcome === 'unchanged') {
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(source, { pointerId: 1 });
    fireEvent.click(source, { detail: 1 });
  } else {
    fireEvent.pointerUp(source, { pointerId: 1 });
    fireEvent.click(source, { detail: 1 });
    act(() => vi.advanceTimersByTime(0));
    fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(destination, { pointerId: 1 });
    fireEvent.click(destination, { detail: 1 });
  }
  vi.useRealTimers();
  await waitFor(() => expect(document.querySelector('[data-product-id="1"]')?.textContent).toContain('7,00'));
  expect(mocks.api.products).toHaveBeenCalledTimes(2);
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(
    outcome === 'saved' ? ['2', '1'] : ['1', '2'],
  );
  if (outcome === 'saved') {
    fireEvent.click(document.querySelector('[data-product-id="1"]')!);
    await waitFor(async () => expect((await loadState()).active_cart.lines.map(line => line.unit_amount_cents)).toEqual([500, 700]));
    expect((await loadState()).cash_balance_cents).toBe(1200);
  }
});

it('defers a refresh again if another reorder starts before the first retry finishes', async () => {
  const originalDrink: Product = { ...drink, position: 7 };
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 20 };
  const firstOrder = [{ ...tea, position: 0 }, { ...originalDrink, position: 1, price_cents: 600 }];
  const finalOrder = [{ ...originalDrink, position: 0, price_cents: 700 }, { ...tea, position: 1 }];
  let finishFirstRetry!: (products: Product[]) => void;
  mocks.api.products.mockResolvedValue(finalOrder)
    .mockResolvedValueOnce([originalDrink, tea])
    .mockImplementationOnce(() => new Promise<Product[]>(resolve => { finishFirstRetry = resolve; }));
  mocks.refreshSession.mockResolvedValue({ access_token: 'fresh-token', profile: { email: 'operator@example.test' } });
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });
  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.click(screen.getByRole('button', { name: /Refresh session/ }));
  await act(async () => { await Promise.resolve(); });
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination, { detail: 1 });
  await act(async () => { await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(2);

  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  await act(async () => { finishFirstRetry(firstOrder); await Promise.resolve(); });
  expect(mocks.api.products).toHaveBeenCalledTimes(2);
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination, { detail: 1 });
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source, { detail: 1 });
  vi.useRealTimers();
  await waitFor(() => expect(document.querySelector('[data-product-id="1"]')?.textContent).toContain('7,00'));
  expect(mocks.api.products).toHaveBeenCalledTimes(3);
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(['1', '2']);
});

it('reports a failed deferred refresh without retrying indefinitely', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValueOnce([drink, tea]).mockRejectedValue(new Error('network unavailable'));
  mocks.refreshSession.mockResolvedValue({ access_token: 'fresh-token', profile: { email: 'operator@example.test' } });
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.click(screen.getByRole('button', { name: /Refresh session/ }));
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reorder' }));
  vi.useRealTimers();
  await screen.findByText(/Catalog could not be loaded: network unavailable/);
  expect(mocks.api.products).toHaveBeenCalledTimes(2);
});

it('restores the checkout order and reports a concurrent catalog change', async () => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  mocks.api.reorderProducts.mockRejectedValue(new mocks.ApiError(409, 'product order changed elsewhere; reload the catalog and try again'));
  render(<App />);
  const source = await screen.findByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source);
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination);
  vi.useRealTimers();
  await screen.findByText(/product order changed elsewhere/i);
  expect(Array.from(document.querySelectorAll('[data-product-id]')).map(element => element.getAttribute('data-product-id'))).toEqual(['1', '2']);
});

it.each([false, true])('preserves a reordered position in an open product edit (position explicitly edited: %s)', async explicitPosition => {
  const tea: Product = { ...drink, id: 2, name: 'Tea', position: 1 };
  mocks.api.products.mockResolvedValue([drink, tea]);
  mocks.api.updateProduct.mockImplementation(async (_token, _id, input) => ({ ...drink, ...input }));
  render(<App />);
  await screen.findByRole('button', { name: /Drink/ });
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  fireEvent.click(within(screen.getByRole('row', { name: /Drink/ })).getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited drink' } });
  if (explicitPosition) fireEvent.change(screen.getByLabelText('Order'), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: /Checkout/ }));
  const source = screen.getByRole('button', { name: /Drink/ });
  const destination = screen.getByRole('button', { name: /Tea/ });

  vi.useFakeTimers();
  fireEvent.pointerDown(source, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(7000));
  fireEvent.pointerUp(source, { pointerId: 1 });
  fireEvent.click(source);
  act(() => vi.advanceTimersByTime(0));
  fireEvent.pointerDown(destination, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(destination, { pointerId: 1 });
  fireEvent.click(destination);
  vi.useRealTimers();
  await screen.findByText('Product order saved');
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  expect((screen.getByLabelText('Order') as HTMLInputElement).value).toBe(explicitPosition ? '5' : '1');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.api.updateProduct).toHaveBeenCalledWith('token', 1, expect.objectContaining({
    name: 'Edited drink', position: explicitPosition ? 5 : 1,
  }), 1, 0));
});

it('keeps an edit open when the server reports a stale product revision', async () => {
  mocks.api.updateProduct.mockRejectedValue(new mocks.ApiError(409, 'product changed elsewhere; cancel this edit and reopen it to review current values'));
  render(<App />);
  await screen.findByRole('button', { name: /Drink/ });
  fireEvent.click(screen.getByRole('button', { name: /Products/ }));
  fireEvent.click(within(screen.getByRole('row', { name: /Drink/ })).getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited drink' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('product changed');
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Edited drink');
  expect(mocks.api.updateProduct).toHaveBeenCalledWith('token', 1, expect.anything(), 0, 0);
});
