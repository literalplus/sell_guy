import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'oidc-client-ts';
import { ArrowDownToLine, ArrowLeftRight, Banknote, CircleDollarSign, Cloud, Info, Minus, Plus, RefreshCw, Settings, ShoppingBasket, Trash2, Undo2, X } from 'lucide-react';
import { api, ApiError } from './api';
import { accessTokenFor, callbackOrStoredUser, createUserManager, isAuthenticated, startOidcStateCleanup, tryRefreshSession } from './auth';
import { Button } from './components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card';
import { Dialog } from './components/ui/dialog';
import { Input } from './components/ui/input';
import { changeDue, formatMoney, parseCurrencyToCents, todayTakings, totals } from './money';
import { addProductToCart, changeLineQuantity, discardActiveCart, donateChange, loadState, queueActiveCart, recordDrawerChange, updateState } from './store';
import type { CartLine, PersistedState, Product, ProductColor, RuntimeConfig } from './types';

type View = 'checkout' | 'products' | 'ledger';
type DialogMode = 'custom' | 'donation' | 'manual-set' | 'manual-subtract' | null;
type CartUndo = { before: PersistedState['active_cart']; after: PersistedState['active_cart'] };

const euroCoins = [
  { label: '1 c', cents: 1, ariaLabel: '1 cent coin', style: 'copper' },
  { label: '2 c', cents: 2, ariaLabel: '2 cent coin', style: 'copper' },
  { label: '5 c', cents: 5, ariaLabel: '5 cent coin', style: 'copper' },
  { label: '10 c', cents: 10, ariaLabel: '10 cent coin', style: 'gold' },
  { label: '20 c', cents: 20, ariaLabel: '20 cent coin', style: 'gold' },
  { label: '50 c', cents: 50, ariaLabel: '50 cent coin', style: 'gold' },
  { label: '€1', cents: 100, ariaLabel: '1 euro coin', style: 'bimetal' },
  { label: '€2', cents: 200, ariaLabel: '2 euro coin', style: 'bimetal' },
];
const euroBanknotes = [
  { label: '€5', cents: 500, ariaLabel: '5 euro banknote', style: 'five' },
  { label: '€10', cents: 1000, ariaLabel: '10 euro banknote', style: 'ten' },
  { label: '€20', cents: 2000, ariaLabel: '20 euro banknote', style: 'twenty' },
  { label: '€50', cents: 5000, ariaLabel: '50 euro banknote', style: 'fifty' },
  { label: '€100', cents: 10000, ariaLabel: '100 euro banknote', style: 'hundred' },
  { label: '€200', cents: 20000, ariaLabel: '200 euro banknote', style: 'two-hundred' },
];
const productColors: ProductColor[] = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald',
  'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple',
  'fuchsia', 'pink', 'rose', 'olive',
];
const initialProductForm = { name: '', display_name: '', price: '', position: '14', color: 'olive' as ProductColor, enabled: true };

function newId() { return crypto.randomUUID(); }
function sameCart(left: PersistedState['active_cart'], right: PersistedState['active_cart']) {
  return left.cart_uuid === right.cart_uuid && JSON.stringify(left.lines) === JSON.stringify(right.lines);
}

export default function App() {
  const [state, setState] = useState<PersistedState | null>(null);
  const [runtime, setRuntime] = useState<RuntimeConfig | null>(null);
  const [manager, setManager] = useState<ReturnType<typeof createUserManager> | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const sessionWasAuthenticatedRef = useRef(false);
  const authRedirecting = useRef(false);
  const signingOut = useRef(false);
  const authInitialization = useRef<{ runtime: RuntimeConfig; manager: ReturnType<typeof createUserManager>; session: Promise<User | null> } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const productsRef = useRef<Product[]>([]);
  const catalogGenerationRef = useRef(0);
  const catalogReadSequenceRef = useRef(0);
  const catalogRefreshPendingRef = useRef(false);
  const suppressCheckoutRefreshGenerationRef = useRef(-1);
  const [catalogRefreshSequence, setCatalogRefreshSequence] = useState(0);
  const [managedProducts, setManagedProducts] = useState<Product[]>([]);
  const catalogMutationInProgressRef = useRef(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [reorderProductId, setReorderProductId] = useState<number | null>(null);
  const [holdProgress, setHoldProgress] = useState(0);
  const reorderProductIdRef = useRef<number | null>(null);
  const reorderOriginalRef = useRef<Product[] | null>(null);
  const productOrderSavingRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  const holdProgressTimerRef = useRef<number | null>(null);
  const holdOriginRef = useRef<{ x: number; y: number; pointerId: number; kind: 'touch' | 'pointer'; productId: number } | null>(null);
  const suppressProductClickRef = useRef(false);
  const reorderMovedRef = useRef(false);
  const [view, setView] = useState<View>('checkout');
  const [dialogMode, setDialogMode] = useState<DialogMode>(null);
  const [dialogAmount, setDialogAmount] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [saleDetailsOpen, setSaleDetailsOpen] = useState(false);
  const [received, setReceived] = useState('');
  const [donatingChange, setDonatingChange] = useState(false);
  const donatingChangeRef = useRef(false);
  const [cashDenominationsOpen, setCashDenominationsOpen] = useState(false);
  const receivedInputRef = useRef<HTMLInputElement>(null);
  const [cartUndoStack, setCartUndoStack] = useState<CartUndo[]>([]);
  const [undoing, setUndoing] = useState(false);
  const undoingRef = useRef(false);
  const [status, setStatus] = useState('Bereit');
  const [loadingError, setLoadingError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [uploading, setUploading] = useState(false);
  const uploadInProgress = useRef(false);
  const [productDraft, setProductDraft] = useState<Product | null>(null);
  const productDraftRef = useRef<Product | null>(null);
  productDraftRef.current = productDraft;
  const [productForm, setProductForm] = useState(initialProductForm);
  const [productError, setProductError] = useState('');
  const [now, setNow] = useState(() => new Date());

  const identityEmail = user?.profile.email ?? state?.email ?? null;
  const sums = useMemo(() => totals(state?.active_cart.lines ?? []), [state?.active_cart.lines]);
  const takingsToday = useMemo(() => todayTakings(state?.ledger ?? [], now), [state?.ledger, now]);
  const pendingCount = state?.pending.filter(item => item.status === 'queued').length ?? 0;
  const addReceivedDenomination = (cents: number) => {
    const total = (parseCurrencyToCents(received, true) ?? 0) + cents;
    if (Number.isSafeInteger(total)) setReceived(`${Math.floor(total / 100)},${String(total % 100).padStart(2, '0')}`);
  };

  const flushDeferredCatalogRefresh = () => {
    if (!catalogRefreshPendingRef.current || reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) return;
    catalogRefreshPendingRef.current = false;
    setCatalogRefreshSequence(sequence => sequence + 1);
  };

  const deferCatalogRefresh = () => {
    catalogRefreshPendingRef.current = true;
    flushDeferredCatalogRefresh();
  };

  const clearHoldProgress = () => {
    if (holdProgressTimerRef.current !== null) window.clearInterval(holdProgressTimerRef.current);
    holdProgressTimerRef.current = null;
    setHoldProgress(0);
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => () => {
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    if (holdProgressTimerRef.current !== null) window.clearInterval(holdProgressTimerRef.current);
  }, []);

  useEffect(() => {
    loadState().then(setState).catch(error => setLoadingError(`Browser storage could not be opened: ${String(error)}`));
    api.runtimeConfig().then(setRuntime).catch(error => setLoadingError(`Could not load app configuration: ${String(error)}`));
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => { window.removeEventListener('online', updateOnline); window.removeEventListener('offline', updateOnline); };
  }, []);

  useEffect(() => {
    if (!runtime) return;
    let initialization = authInitialization.current;
    if (!initialization || initialization.runtime !== runtime) {
      const auth = createUserManager(runtime);
      initialization = { runtime, manager: auth, session: callbackOrStoredUser(auth) };
      authInitialization.current = initialization;
    }
    const auth = initialization.manager;
    setManager(auth);
    let active = true;
    const stopOidcStateCleanup = startOidcStateCleanup(auth);
    const redirectToIdp = () => {
      if (!active || authRedirecting.current || signingOut.current) return;
      authRedirecting.current = true;
      void auth.signinRedirect().catch(error => {
        authRedirecting.current = false;
        if (active) setLoadingError(`Sign-in could not be started: ${String(error)}`);
      });
    };
    const onUserLoaded = (loaded: User) => {
      if (!active) return;
      if (!isAuthenticated(loaded)) {
        if (sessionWasAuthenticatedRef.current) {
          setStatus('Session expired. Try Refresh session to renew it without losing the current sale.');
          return;
        }
        setUser(null);
        setAuthReady(false);
        redirectToIdp();
        return;
      }
      authRedirecting.current = false;
      sessionWasAuthenticatedRef.current = true;
      setUser(loaded);
      setAuthReady(true);
    };
    const onUserUnloaded = () => {
      if (!active) return;
      if (sessionWasAuthenticatedRef.current) {
        setStatus('Session expired. Try Refresh session to renew it without losing the current sale.');
        return;
      }
      setUser(null);
      setAuthReady(false);
      redirectToIdp();
    };
    auth.events.addUserLoaded(onUserLoaded);
    auth.events.addUserUnloaded(onUserUnloaded);
    initialization.session.then(current => {
      if (!active) return;
      if (isAuthenticated(current)) onUserLoaded(current);
      else redirectToIdp();
    }).catch(error => {
      if (active) setLoadingError(`Sign-in could not be completed: ${String(error)}`);
    });
    return () => {
      active = false;
      stopOidcStateCleanup();
      auth.events.removeUserLoaded(onUserLoaded);
      auth.events.removeUserUnloaded(onUserUnloaded);
    };
  }, [runtime]);

  useEffect(() => {
    if (!manager || !user?.access_token) return;
    if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
      catalogRefreshPendingRef.current = true;
      return;
    }
    let active = true;
    const generation = catalogGenerationRef.current;
    const requestSequence = ++catalogReadSequenceRef.current;
    accessTokenFor(manager).then(token => {
      if (!active) return;
      if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
        deferCatalogRefresh();
        return;
      }
      if (generation !== catalogGenerationRef.current) {
        if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
        return;
      }
      if (requestSequence !== catalogReadSequenceRef.current) return;
      if (token) return api.products(token).then(result => {
        if (!active) return;
        if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
          deferCatalogRefresh();
          return;
        }
        if (generation !== catalogGenerationRef.current) {
          if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
          return;
        }
        if (requestSequence !== catalogReadSequenceRef.current) return;
        const ordered = [...result].sort((a, b) => a.position - b.position || a.id - b.id);
        productsRef.current = ordered;
        setProducts(ordered);
        setManagedProducts(ordered);
      });
    }).catch(error => {
      if (!active) return;
      if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
        deferCatalogRefresh();
      } else if (generation !== catalogGenerationRef.current) {
        if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
      } else if (requestSequence === catalogReadSequenceRef.current && online) setStatus(`Catalog could not be loaded: ${message(error)}`);
    });
    return () => { active = false; };
  }, [manager, user?.access_token, online, catalogRefreshSequence]);

  useEffect(() => {
    if (!state || !user?.profile.email || state.email === user.profile.email) return;
    commit(current => ({ ...current, email: user.profile.email ?? null })).catch(() => setStatus('Could not save the operator identity locally'));
  }, [user?.profile.email, state?.email]);

  const commit = useCallback(async (transform: (current: PersistedState) => PersistedState) => {
    const next = await updateState(transform);
    setState(next);
    return next;
  }, []);

  const commitCartEdit = useCallback(async (transform: (current: PersistedState) => PersistedState) => {
    const undo = { current: null as CartUndo | null };
    const next = await commit(current => {
      const updated = transform(current);
      if (updated !== current && updated.active_cart !== current.active_cart) {
        undo.current = { before: structuredClone(current.active_cart), after: structuredClone(updated.active_cart) };
      }
      return updated;
    });
    if (undo.current) setCartUndoStack(stack => [...stack, undo.current!]);
    return next;
  }, [commit]);

  const addLedgerDelta = (current: PersistedState, delta: number, reason: 'sale' | 'donation' | 'reversal', cartUuid: string) =>
    recordDrawerChange(current, delta, reason, identityEmail, cartUuid);

  const addDonation = async (cents: number) => {
    if (!Number.isSafeInteger(cents) || cents <= 0) return;
    await commitCartEdit(current => {
      const cartUuid = current.active_cart.cart_uuid;
      const line: CartLine = { id: newId(), kind: 'donation', product_id: null, description: 'Spende', unit_amount_cents: cents, quantity: 1, line_total_cents: cents };
      return { ...addLedgerDelta(current, cents, 'donation', cartUuid), active_cart: { ...current.active_cart, lines: [...current.active_cart.lines, line] } };
    });
  };

  const moveProductInOrder = (sourceId: number, targetId: number) => {
    if (sourceId === targetId) return;
    const ordered = [...productsRef.current].sort((a, b) => a.position - b.position || a.id - b.id);
    const from = ordered.findIndex(product => product.id === sourceId);
    const to = ordered.findIndex(product => product.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const [moving] = ordered.splice(from, 1);
    ordered.splice(to, 0, moving);
    const next = ordered.map((product, position) => ({ ...product, position }));
    reorderMovedRef.current = true;
    productsRef.current = next;
    setProducts(next);
    setManagedProducts(old => old.map(product => {
      const position = next.find(item => item.id === product.id)?.position;
      return position === undefined ? product : { ...product, position };
    }).sort((a, b) => a.position - b.position || a.id - b.id));
  };

  const restoreProductPositions = (before: Product[]) => {
    const positions = new Map(before.map(product => [product.id, product.position]));
    const restore = (items: Product[]) => items.map(product => {
      const position = positions.get(product.id);
      return position === undefined ? product : { ...product, position };
    }).sort((a, b) => a.position - b.position || a.id - b.id);
    const restored = restore(productsRef.current);
    productsRef.current = restored;
    setProducts(restored);
    setManagedProducts(restore);
  };

  const persistProductOrder = async () => {
    const before = reorderOriginalRef.current;
    const ordered = [...productsRef.current].sort((a, b) => a.position - b.position || a.id - b.id);
    reorderProductIdRef.current = null;
    setReorderProductId(null);
    holdOriginRef.current = null;
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
    reorderOriginalRef.current = null;
    if (!before) {
      flushDeferredCatalogRefresh();
      return;
    }
    if (before.length === ordered.length && before.every((product, index) => ordered[index]?.id === product.id)) {
      restoreProductPositions(before);
      catalogGenerationRef.current += 1;
      flushDeferredCatalogRefresh();
      return;
    }
    productOrderSavingRef.current = true;
    catalogMutationInProgressRef.current = true;
    catalogReadSequenceRef.current += 1;
    try {
      if (!manager || !online) throw new Error('Reordering requires an online session');
      const token = await accessTokenFor(manager);
      if (!token) throw new Error('Session expired. Refresh the session before reordering products.');
      await api.reorderProducts(token, ordered.map(product => product.id), before.map(({ id, position }) => ({ id, position })));
      const draft = productDraftRef.current;
      const updatedPosition = ordered.find(product => product.id === draft?.id)?.position;
      if (draft && updatedPosition !== undefined && updatedPosition !== draft.position) {
        setProductForm(form => form.position === String(draft.position) ? { ...form, position: String(updatedPosition) } : form);
        setProductDraft(current => current?.id === draft.id ? { ...current, position: updatedPosition } : current);
      }
      setStatus('Product order saved');
    } catch (error) {
      restoreProductPositions(before);
      setStatus(`Product order was not saved: ${message(error)}`);
      // The server may have committed the reorder even if its response was lost.
      catalogRefreshPendingRef.current = true;
    } finally {
      catalogGenerationRef.current += 1;
      productOrderSavingRef.current = false;
      catalogMutationInProgressRef.current = false;
      flushDeferredCatalogRefresh();
    }
  };

  const cancelProductOrder = () => {
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
    clearHoldProgress();
    holdOriginRef.current = null;
    reorderProductIdRef.current = null;
    setReorderProductId(null);
    const original = reorderOriginalRef.current;
    reorderOriginalRef.current = null;
    if (original) {
      restoreProductPositions(original);
      catalogGenerationRef.current += 1;
    }
    flushDeferredCatalogRefresh();
  };

  const startProductHold = (product: Product, x: number, y: number, pointerId: number, kind: 'touch' | 'pointer') => {
    if (!manager || !online || productOrderSavingRef.current || catalogMutationInProgressRef.current || holdOriginRef.current) return;
    if (reorderProductIdRef.current !== null) {
      holdOriginRef.current = { x, y, pointerId, kind, productId: product.id };
      reorderMovedRef.current = false;
      return;
    }
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdOriginRef.current = { x, y, pointerId, kind, productId: product.id };
    if (kind === 'touch') {
      const startedAt = Date.now();
      setHoldProgress(0);
      holdProgressTimerRef.current = window.setInterval(() => {
        setHoldProgress(Math.min(100, ((Date.now() - startedAt) / 7000) * 100));
      }, 50);
    }
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      clearHoldProgress();
      catalogGenerationRef.current += 1;
      reorderOriginalRef.current = structuredClone(productsRef.current);
      reorderProductIdRef.current = product.id;
      reorderMovedRef.current = false;
      setReorderProductId(product.id);
      suppressProductClickRef.current = true;
      setStatus(`Reordering ${product.name}: drag or tap another product, then release`);
    }, 7000);
  };

  const reauthenticate = async () => {
    if (!manager) return;
    try {
      const refreshed = await tryRefreshSession(manager);
      if (refreshed) {
        setUser(refreshed);
        setStatus('Session refreshed silently');
        return;
      }
      if (!window.confirm('Your session could not be refreshed silently. Sign in again? Your current sale will be kept.')) return;
      authRedirecting.current = true;
      await manager.signinRedirect();
    } catch (error) {
      authRedirecting.current = false;
      setStatus(`Reauthentication could not be started: ${message(error)}`);
    }
  };

  const openProducts = () => {
    setView('products');
    if (!manager) return;
    if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
      catalogRefreshPendingRef.current = true;
      return;
    }
    const generation = catalogGenerationRef.current;
    const requestSequence = ++catalogReadSequenceRef.current;
    void accessTokenFor(manager).then(token => {
      if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
        deferCatalogRefresh();
        return null;
      }
      if (generation !== catalogGenerationRef.current) {
        if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
        return null;
      }
      if (requestSequence !== catalogReadSequenceRef.current) return null;
      return token ? api.products(token) : null;
    }).then(result => {
      if (!result) return;
      if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
        deferCatalogRefresh();
        return;
      }
      if (generation !== catalogGenerationRef.current) {
        if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
        return;
      }
      if (requestSequence !== catalogReadSequenceRef.current) return;
      setManagedProducts([...result].sort((a, b) => a.position - b.position || a.id - b.id));
    }).catch(error => {
      if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
        deferCatalogRefresh();
      } else if (generation !== catalogGenerationRef.current) {
        if (suppressCheckoutRefreshGenerationRef.current !== catalogGenerationRef.current) deferCatalogRefresh();
      } else if (requestSequence === catalogReadSequenceRef.current) setProductError(message(error));
    });
  };

  const refreshProducts = () => {
    setProductError('');
    if (reorderProductIdRef.current !== null || productOrderSavingRef.current || catalogMutationInProgressRef.current) {
      catalogRefreshPendingRef.current = true;
      setStatus('Product refresh queued until catalog changes finish');
      return;
    }
    setCatalogRefreshSequence(sequence => sequence + 1);
  };

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.kind !== 'pointer' || origin.pointerId !== event.pointerId) return;
      if (origin && origin.pointerId === event.pointerId && holdTimerRef.current !== null) {
        if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 14) {
          window.clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
          holdOriginRef.current = null;
          clearHoldProgress();
        }
      }
      const sourceId = reorderProductIdRef.current;
      if (sourceId === null) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-product-id]');
      const targetId = Number(target?.dataset.productId);
      if (Number.isInteger(targetId) && targetId > 0) moveProductInOrder(sourceId, targetId);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!holdOriginRef.current || holdOriginRef.current.kind !== 'pointer' || holdOriginRef.current.pointerId !== event.pointerId) return;
      if (reorderProductIdRef.current !== null) {
        holdOriginRef.current = null;
        if (reorderMovedRef.current) {
          suppressProductClickRef.current = true;
          void persistProductOrder();
        }
        window.setTimeout(() => { suppressProductClickRef.current = false; }, 0);
      }
      else {
        if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
        holdOriginRef.current = null;
      }
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (!holdOriginRef.current || holdOriginRef.current.kind !== 'pointer' || holdOriginRef.current.pointerId !== event.pointerId) return;
      if (reorderProductIdRef.current !== null) {
        holdOriginRef.current = null;
        suppressProductClickRef.current = false;
        setStatus('Reorder active: touch and drag the product again, or tap its destination.');
      } else onPointerUp(event);
    };
    const touchById = (touches: TouchList, id: number) => Array.from(touches).find(touch => touch.identifier === id);
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        if (holdOriginRef.current?.kind === 'touch' && reorderProductIdRef.current === null) {
          if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
          holdOriginRef.current = null;
          clearHoldProgress();
        }
        return;
      }
      if (!(event.target instanceof Element)) return;
      if (reorderProductIdRef.current === null) suppressProductClickRef.current = false;
      const tile = event.target.closest<HTMLElement>('[data-product-id]');
      const product = productsRef.current.find(item => item.id === Number(tile?.dataset.productId));
      if (!product) return;
      const touch = event.changedTouches[0];
      startProductHold(product, touch.clientX, touch.clientY, touch.identifier, 'touch');
    };
    const onTouchMove = (event: TouchEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.kind !== 'touch') return;
      const touch = touchById(event.changedTouches, origin.pointerId);
      if (!touch) return;
      if (reorderProductIdRef.current === null) {
        if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 14) {
          if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
          holdOriginRef.current = null;
          clearHoldProgress();
        }
        return;
      }
      if (event.cancelable) event.preventDefault();
      const target = document.elementFromPoint(touch.clientX, touch.clientY)?.closest<HTMLElement>('[data-product-id]');
      const targetId = Number(target?.dataset.productId);
      if (Number.isInteger(targetId) && targetId > 0) moveProductInOrder(reorderProductIdRef.current, targetId);
    };
    const onTouchEnd = (event: TouchEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.kind !== 'touch') return;
      const touch = touchById(event.changedTouches, origin.pointerId);
      if (!touch) return;
      holdOriginRef.current = null;
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
      clearHoldProgress();
      const sourceId = reorderProductIdRef.current;
      if (sourceId === null) return;
      if (event.cancelable) event.preventDefault();
      const target = document.elementFromPoint(touch.clientX, touch.clientY)?.closest<HTMLElement>('[data-product-id]');
      const targetId = Number(target?.dataset.productId ?? origin.productId);
      if (!reorderMovedRef.current && targetId !== sourceId) moveProductInOrder(sourceId, targetId);
      if (reorderMovedRef.current) void persistProductOrder();
      suppressProductClickRef.current = true;
      window.setTimeout(() => { suppressProductClickRef.current = false; }, 500);
    };
    const onTouchCancel = (event: TouchEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.kind !== 'touch' || !touchById(event.changedTouches, origin.pointerId)) return;
      holdOriginRef.current = null;
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
      clearHoldProgress();
      if (reorderProductIdRef.current !== null) setStatus('Reorder active: touch and drag the product again, or tap its destination.');
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: false });
    window.addEventListener('touchcancel', onTouchCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchCancel);
    };
  });

  const addProduct = useCallback(async (product: Product) => {
    if (!state) return;
    try {
      await commitCartEdit(current => {
        return addProductToCart(current, product, identityEmail);
      });
      setStatus(`${product.name} added`);
    } catch (error) { setStatus(`Cart change was not saved: ${message(error)}`); }
  }, [state, commitCartEdit, identityEmail]);

  const changeQuantity = useCallback(async (line: CartLine, amount: number) => {
    if (!state || line.kind === 'donation') return;
    try {
      await commitCartEdit(current => {
        const actual = current.active_cart.lines.find(item => item.id === line.id);
        if (!actual) return current;
        const nextQuantity = actual.quantity + amount;
        if (nextQuantity < 1) return current;
        const delta = actual.unit_amount_cents * amount;
        const lines = current.active_cart.lines.map(item => item.id === line.id ? changeLineQuantity(item, nextQuantity) : item);
        return { ...addLedgerDelta(current, delta, delta > 0 ? 'sale' : 'reversal', current.active_cart.cart_uuid), active_cart: { ...current.active_cart, lines } };
      });
    } catch (error) { setStatus(`Quantity change was not saved: ${message(error)}`); }
  }, [state, commitCartEdit, identityEmail]);

  const removeLine = useCallback(async (line: CartLine) => {
    if (!state) return;
    try {
      await commitCartEdit(current => {
        const actual = current.active_cart.lines.find(item => item.id === line.id);
        if (!actual) return current;
        const lines = current.active_cart.lines.filter(item => item.id !== line.id);
        return { ...addLedgerDelta(current, -actual.line_total_cents, 'reversal', current.active_cart.cart_uuid), active_cart: { ...current.active_cart, lines } };
      });
    } catch (error) { setStatus(`Line removal was not saved: ${message(error)}`); }
  }, [state, commitCartEdit, identityEmail]);

  const undoLastCartEdit = async () => {
    if (undoingRef.current || cartUndoStack.length === 0) return;
    undoingRef.current = true;
    setUndoing(true);
    const cartUndo = cartUndoStack[cartUndoStack.length - 1];
    let undone = false;
    try {
      await commit(current => {
        if (!sameCart(current.active_cart, cartUndo.after)) return current;
        const delta = totals(cartUndo.before.lines).due - totals(current.active_cart.lines).due;
        const reversed = delta === 0 ? current : recordDrawerChange(current, delta, 'reversal', identityEmail, current.active_cart.cart_uuid);
        undone = true;
        return { ...reversed, active_cart: structuredClone(cartUndo.before) };
      });
      setCartUndoStack(stack => {
        if (stack[stack.length - 1] !== cartUndo) return stack;
        return undone ? stack.slice(0, -1) : [];
      });
      setStatus(undone ? 'Last cart change undone' : 'Cart changed elsewhere; undo is no longer available');
    } catch (error) { setStatus(`Could not undo the last cart change: ${message(error)}`); }
    finally { undoingRef.current = false; setUndoing(false); }
  };

  const openAmountDialog = (mode: DialogMode) => { setDialogAmount(''); setDialogError(''); setDialogMode(mode); };

  const submitAmount = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!state || !dialogMode) return;
    if (dialogMode === 'manual-set') {
      const target = parseSignedCurrency(dialogAmount);
      if (target === null) { setDialogError('Enter a valid signed EUR amount (for example −2.50 or 12,34).'); return; }
      try {
        await commit(current => recordDrawerChange(current, target - current.cash_balance_cents, 'manual_set', identityEmail));
        setStatus('Drawer balance updated'); setDialogMode(null);
      } catch (error) { setDialogError(`Could not save drawer adjustment: ${message(error)}`); }
      return;
    }
    const cents = parseCurrencyToCents(dialogAmount);
    if (cents === null) { setDialogError('Enter a positive amount with at most two decimal places.'); return; }
    try {
      if (dialogMode === 'manual-subtract') {
        await commit(current => recordDrawerChange(current, -cents, 'manual_subtract', identityEmail));
      } else {
        const kind = dialogMode;
        if (kind === 'donation') await addDonation(cents);
        else await commitCartEdit(current => {
          const cartUuid = current.active_cart.cart_uuid;
          const line: CartLine = { id: newId(), kind, product_id: null, description: 'Sonstiger Artikel', unit_amount_cents: cents, quantity: 1, line_total_cents: cents };
          return { ...addLedgerDelta(current, cents, 'sale', cartUuid), active_cart: { ...current.active_cart, lines: [...current.active_cart.lines, line] } };
        });
      }
      setDialogMode(null); setStatus(dialogMode === 'manual-subtract' ? 'Drawer adjustment saved' : 'Item added');
    } catch (error) { setDialogError(`Could not save this change: ${message(error)}`); }
  };

  const discardCart = async () => {
    if (!state || state.active_cart.lines.length === 0) return;
    if (!window.confirm('Discard this sale? Drawer effects will be reversed.')) return;
    try {
      await commit(current => discardActiveCart(current, identityEmail));
      setCartUndoStack([]);
      setReceived(''); setStatus('Sale discarded and drawer entries reversed');
    } catch (error) { setStatus(`Sale was not discarded: ${message(error)}`); }
  };

  const tryUpload = useCallback(async (current: PersistedState) => {
    if (uploadInProgress.current) return;
    const queued = current.pending.filter(item => item.status === 'queued');
    if (queued.length === 0) { setStatus('No queued invoices to upload'); return; }
    if (!online) { setStatus('Cannot retry invoice uploads while offline'); return; }
    if (!manager) { setStatus('Cannot retry invoice uploads: sign-in is unavailable'); return; }

    uploadInProgress.current = true;
    setUploading(true);
    setStatus(`Uploading ${queued.length} queued invoice${queued.length === 1 ? '' : 's'}…`);
    try {
      let token = await accessTokenFor(manager);
      if (!token) { setStatus('Cannot upload invoices: use Refresh session to renew your sign-in'); return; }
      let uploaded = 0;
      let blocked = 0;
      for (const pending of queued) {
        try {
          let result: Awaited<ReturnType<typeof api.submitInvoice>>;
          try {
            result = await api.submitInvoice(token, pending.snapshot);
          } catch (error) {
            if (!(error instanceof ApiError) || (error.status !== 401 && error.status !== 403)) throw error;
            const refreshed = await tryRefreshSession(manager);
            if (!refreshed) {
              throw new Error('Silent session refresh failed; the invoice remains queued. Use Refresh session to sign in again.');
            }
            token = refreshed.access_token;
            setUser(refreshed);
            result = await api.submitInvoice(token, pending.snapshot);
          }
          current = await updateState(stateNow => ({ ...stateNow, pending: stateNow.pending.filter(item => item.snapshot.cart_uuid !== pending.snapshot.cart_uuid) }));
          setState(current);
          uploaded += 1;
          setStatus(`Invoice stored (${result.invoice_id})`);
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            current = await updateState(stateNow => ({ ...stateNow, pending: stateNow.pending.map(item => item.snapshot.cart_uuid === pending.snapshot.cart_uuid ? { ...item, status: 'blocked', message: error.message } : item) }));
            setState(current);
            blocked += 1;
            setStatus(`Invoice blocked: ${error.message}`);
          } else {
            setStatus(`Invoice queued for retry: ${message(error)}`);
            return;
          }
        }
      }
      setStatus(`Upload finished: ${uploaded} uploaded${blocked > 0 ? `, ${blocked} blocked` : ''}`);
    } catch (error) {
      setStatus(`Invoice upload could not start: ${message(error)}`);
    } finally {
      uploadInProgress.current = false;
      setUploading(false);
    }
  }, [manager, online]);

  useEffect(() => {
    if (!state?.pending.some(item => item.status === 'queued') || !online || !manager) return;
    void tryUpload(state);
    const retryTimer = window.setInterval(() => void tryUpload(state), 15_000);
    return () => window.clearInterval(retryTimer);
  }, [state, online, manager, tryUpload]);

  const saveSale = async () => {
    setCashDenominationsOpen(false);
    if (!state || state.active_cart.lines.length === 0) return;
    try {
      await commit(current => queueActiveCart(current));
      setCartUndoStack([]);
      setReceived('');
      setStatus(online ? 'Invoice saved locally; uploading…' : 'Invoice saved to the offline queue');
    } catch (error) { setStatus(`Sale was not saved: ${message(error)}`); }
  };

  const saveProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manager || !user) { setProductError('Sign in to edit products.'); return; }
    if (catalogMutationInProgressRef.current || productOrderSavingRef.current || reorderProductIdRef.current !== null) {
      setProductError('Another catalog change is still being saved. Try again in a moment.');
      return;
    }
    const cents = parseCurrencyToCents(productForm.price);
    const position = Number(productForm.position);
    if (!productForm.name.trim() || cents === null || !Number.isInteger(position) || position < 0) {
      setProductError('Enter a name, positive EUR price, and non-negative whole-number order.'); return;
    }
    const input = { name: productForm.name.trim(), display_name: productForm.display_name.trim() || null, price_cents: cents, position, color: productForm.color, enabled: productForm.enabled };
    catalogMutationInProgressRef.current = true;
    catalogReadSequenceRef.current += 1;
    catalogGenerationRef.current += 1;
    setSavingProduct(true);
    let saved = false;
    try {
      const token = await accessTokenFor(manager);
      if (!token) { setProductError('Your session expired. Use Refresh session to renew it or sign in again to edit products.'); return; }
      const product = productDraft
        ? await api.updateProduct(token, productDraft.id, input, productDraft.position, productDraft.revision)
        : await api.createProduct(token, input);
      saved = true;
      setManagedProducts(current => [...current.filter(item => item.id !== product.id), product].sort((a, b) => a.position - b.position || a.id - b.id));
      const currentCheckout = productsRef.current;
      if (!productDraft) {
        const checkout = [...currentCheckout.filter(item => item.id !== product.id), product]
          .sort((a, b) => a.position - b.position || a.id - b.id);
        productsRef.current = checkout;
        setProducts(checkout);
      } else {
        const checkoutProduct = currentCheckout.find(item => item.id === product.id);
        if (checkoutProduct) {
          const checkout = currentCheckout.map(item => item.id === product.id
            ? { ...item, position: product.position, revision: product.revision }
            : item).sort((a, b) => a.position - b.position || a.id - b.id);
          productsRef.current = checkout;
          setProducts(checkout);
        }
      }
      setProductDraft(null);
      setProductForm({ ...initialProductForm, position: String(managedProducts.length + 1) });
      setProductError('');
      setStatus('Product saved');
    } catch (error) {
      setProductError(message(error));
    } finally {
      catalogMutationInProgressRef.current = false;
      setSavingProduct(false);
      // A failed request may have committed despite a lost response; reconcile
      // rather than assuming it was rolled back. Successful responses are
      // authoritative and are applied directly to both local catalog views.
      if (saved) {
        suppressCheckoutRefreshGenerationRef.current = catalogGenerationRef.current;
        catalogRefreshPendingRef.current = false;
      } else catalogRefreshPendingRef.current = true;
      flushDeferredCatalogRefresh();
    }
  };

  const editProduct = (product: Product) => {
    setProductDraft(product);
    setProductForm({ name: product.name, display_name: product.display_name ?? '', price: (product.price_cents / 100).toFixed(2), position: String(product.position), color: product.color ?? 'olive', enabled: product.enabled });
    setProductError('');
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F2' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !dialogMode && view === 'checkout') {
        event.preventDefault();
        setCashDenominationsOpen(true);
        receivedInputRef.current?.focus();
        return;
      }
      if (event.key === 'Escape' && cashDenominationsOpen) {
        setCashDenominationsOpen(false);
        return;
      }
      if (event.key === 'Escape' && reorderProductId !== null) {
        cancelProductOrder();
        return;
      }
      if (reorderProductId !== null) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable) || dialogMode || view !== 'checkout') return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
        if (cartUndoStack.length > 0) { event.preventDefault(); void undoLastCartEdit(); }
        return;
      }
      const hotkeys = ['q', 'w', 'e', 'a', 's', 'd', 'y', 'x', 'c', 'r', 'f', 'v'];
      const idx = hotkeys.indexOf(event.key.toLowerCase());
      if (idx >= 0) {
        const available = products.filter(product => product.enabled);
        if (available[idx]) { event.preventDefault(); void addProduct(available[idx]); }
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        setView('checkout');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [products, addProduct, dialogMode, view, cartUndoStack.length, undoLastCartEdit, cashDenominationsOpen, reorderProductId]);

  if (loadingError && (!state || !runtime || !manager || !authReady)) return <main className="mx-auto max-w-xl p-8"><Card><CardHeader><CardTitle>Sell Guy could not start</CardTitle></CardHeader><CardContent><p role="alert" className="text-destructive">{loadingError}</p><Button className="mt-5" onClick={() => location.assign('/')}>Try again</Button></CardContent></Card></main>;
  if (!state || !runtime || !manager || !authReady || !user) return <main className="grid min-h-screen place-items-center p-5"><div className="text-center"><div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-primary border-r-transparent"/><p className="text-muted-foreground">Starting Sell Guy…</p></div></main>;

  const dialogTitle = dialogMode === 'custom' ? 'Sonstiger Artikel' : dialogMode === 'donation' ? 'Spende' : dialogMode === 'manual-set' ? 'Kassenstand festlegen' : 'Betrag aus Kasse entnehmen';
  const receivedCents = received === '' ? null : parseCurrencyToCents(received, true);
  const change = receivedCents === null ? null : changeDue(receivedCents, sums.due);

  return <div className="min-h-screen bg-muted/40">
    <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1760px] flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
        <a className="text-xl font-bold tracking-tight" href="#checkout" onClick={event => { event.preventDefault(); setView('checkout'); }}>Sell Guy<span className="text-primary">.</span></a>
        <nav aria-label="Main navigation" className="flex items-center gap-1">
          <Button variant={view === 'checkout' ? 'secondary' : 'ghost'} className="h-11 touch-manipulation" onClick={() => setView('checkout')}><ShoppingBasket size={17}/> Checkout</Button>
          <Button variant={view === 'products' ? 'secondary' : 'ghost'} className="h-11 touch-manipulation" onClick={openProducts}><Settings size={17}/> Products</Button>
          <Button variant={view === 'ledger' ? 'secondary' : 'ghost'} className="h-11 touch-manipulation" onClick={() => setView('ledger')}><ArrowLeftRight size={17}/> Drawer</Button>
        </nav>
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span className="hidden sm:inline">{identityEmail ?? 'Operator'}</span>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${online ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}><span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-600' : 'bg-amber-600'}`}/>{online ? 'Online' : 'Offline'}</span>
          {pendingCount > 0 && <button type="button" aria-label={uploading ? `Uploading ${pendingCount} pending invoices` : `Retry upload of ${pendingCount} pending invoices`} title={online ? 'Retry queued invoice uploads' : 'Retry invoice uploads (currently offline)'} aria-busy={uploading} disabled={uploading} onClick={() => void tryUpload(state)} className="inline-flex items-center gap-1 rounded-sm text-xs hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-70"><Cloud size={15} className={uploading ? 'animate-pulse' : undefined}/> {pendingCount} pending{uploading && <span>· Uploading…</span>}</button>}
          <Button size="sm" variant="outline" onClick={() => void reauthenticate()} title="Try silent refresh first; ask before full sign-in"><RefreshCw size={14}/> Refresh session</Button>
          <Button size="sm" variant="outline" onClick={() => { signingOut.current = true; void manager.signoutRedirect().catch(error => { signingOut.current = false; setStatus(`Sign-out could not be started: ${String(error)}`); }); }}>Sign out</Button>
        </div>
      </div>
    </header>

    <main className="mx-auto max-w-[1760px] p-4 lg:px-6 lg:py-5">
      {view === 'checkout' && <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="space-y-4">
          {products.filter(product => product.enabled).length === 0 && <Card><CardContent className="p-6 text-sm text-muted-foreground">No products are configured yet. Add them in Products.</CardContent></Card>}
          <div className="relative">
            <div className="mb-2 flex items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{reorderProductId !== null ? 'Drag over another product or tap its destination; release to save.' : 'Drag products on desktop; on mobile, hold a product for 7 seconds to reorder.'}</p>{reorderProductId !== null && <Button size="sm" variant="outline" onClick={cancelProductOrder}>Cancel reorder</Button>}</div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-3">
              {products.filter(product => product.enabled).map((product, index) => <button key={product.id} data-product-id={product.id} draggable={typeof window.matchMedia !== 'function' || window.matchMedia('(hover: hover) and (pointer: fine)').matches} onPointerDown={event => {
                if (event.pointerType !== 'touch' && event.button === 0) {
                  if (reorderProductIdRef.current === null) suppressProductClickRef.current = false;
                  startProductHold(product, event.clientX, event.clientY, event.pointerId, 'pointer');
                }
              }} onDragStart={event => {
                if (!manager || !online || productOrderSavingRef.current || catalogMutationInProgressRef.current || reorderProductIdRef.current !== null) {
                  event.preventDefault();
                  return;
                }
                if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
                holdTimerRef.current = null;
                holdOriginRef.current = null;
                clearHoldProgress();
                reorderOriginalRef.current = structuredClone(productsRef.current);
                reorderProductIdRef.current = product.id;
                reorderMovedRef.current = false;
                setReorderProductId(product.id);
                suppressProductClickRef.current = true;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', String(product.id));
              }} onDragOver={event => {
                const sourceId = reorderProductIdRef.current;
                if (sourceId === null || sourceId === product.id) return;
                event.preventDefault();
                moveProductInOrder(sourceId, product.id);
              }} onDrop={event => {
                event.preventDefault();
                if (reorderProductIdRef.current !== null) void persistProductOrder();
              }} onDragEnd={() => {
                if (reorderProductIdRef.current !== null) void persistProductOrder();
                window.setTimeout(() => { suppressProductClickRef.current = false; }, 0);
              }} onContextMenu={event => event.preventDefault()} onClick={event => {
                if (suppressProductClickRef.current && event.detail !== 0) { suppressProductClickRef.current = false; return; }
                if (reorderProductIdRef.current !== null) {
                  if (product.id !== reorderProductIdRef.current) {
                    moveProductInOrder(reorderProductIdRef.current, product.id);
                    void persistProductOrder();
                  }
                  return;
                }
                void addProduct(product);
              }} style={{ backgroundColor: `var(--color-${product.color ?? 'olive'}-300)` }} className={`product-tile group relative flex min-h-28 touch-manipulation flex-col justify-between overflow-hidden rounded-xl border p-3 text-left text-slate-950 shadow-sm transition hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4 ${reorderProductId === product.id ? 'ring-4 ring-primary' : ''} ${reorderProductId !== null ? 'product-tile-reordering cursor-grab' : ''}`}>
                {holdOriginRef.current?.productId === product.id && holdProgress > 0 && <span className="product-hold-progress" style={{ width: `${holdProgress}%` }} role="progressbar" aria-label={`Hold to reorder ${product.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(holdProgress)}/>}
                <span className="relative z-[1] font-semibold leading-snug">{product.display_name ?? product.name}</span><span className="relative z-[1] mt-3 flex items-center justify-between"><span className="text-lg font-bold">{formatMoney(product.price_cents)}</span><kbd className="keyboard-shortcut rounded bg-white/60 px-1.5 py-0.5 text-xs text-slate-700">{['Q','W','E','A','S','D','Y','X','C','R','F','V'][index] ?? ''}</kbd></span>
              </button>)}
              <button onClick={() => openAmountDialog('custom')} className="group flex min-h-28 touch-manipulation flex-col justify-between rounded-xl border bg-muted/70 p-3 text-left text-muted-foreground shadow-sm transition hover:-translate-y-0.5 hover:border-muted-foreground/30 hover:bg-muted hover:shadow-md active:translate-y-0 active:scale-[0.98] active:border-muted-foreground/50 active:bg-muted active:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4">
                <span className="font-semibold leading-snug">Sonstiger Artikel</span><span className="flex items-center gap-2 text-sm font-medium"><Plus size={19}/>Betrag eingeben</span>
              </button>
              <button onClick={() => openAmountDialog('donation')} className="group flex min-h-28 touch-manipulation flex-col justify-between rounded-xl border bg-muted/70 p-3 text-left text-muted-foreground shadow-sm transition hover:-translate-y-0.5 hover:border-muted-foreground/30 hover:bg-muted hover:shadow-md active:translate-y-0 active:scale-[0.98] active:border-muted-foreground/50 active:bg-muted active:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4">
                <span className="font-semibold leading-snug">Spende</span><span className="flex items-center gap-2 text-sm font-medium"><CircleDollarSign size={19}/>Betrag eingeben</span>
              </button>
            </div>
            {cashDenominationsOpen && <div className="absolute inset-x-0 top-0 z-10 min-h-[34rem] rounded-xl border border-primary/30 bg-background/95 p-3 shadow-xl backdrop-blur-sm sm:p-4" data-cash-denominations>
              <div className="mx-auto flex h-full max-w-2xl flex-col rounded-lg bg-card/95 p-3 sm:p-4" role="dialog" aria-label="Quick cash input">
                <div className="space-y-3 overflow-y-auto pb-1">
                  <div><div className="grid grid-cols-4 gap-2">
                    {euroCoins.map(coin => <button key={coin.label} type="button" aria-label={`Add ${coin.ariaLabel}`} onClick={() => addReceivedDenomination(coin.cents)} className="flex min-h-24 touch-manipulation flex-col items-center justify-center gap-1 rounded-lg border bg-muted/40 p-1 transition hover:bg-muted active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className={`cash-coin cash-coin-${coin.style}`}>{coin.label}</span></button>)}
                  </div></div>
                  <div><div className="grid grid-cols-3 gap-2">
                    {euroBanknotes.map(note => <button key={note.label} type="button" aria-label={`Add ${note.ariaLabel}`} onClick={() => addReceivedDenomination(note.cents)} className="flex min-h-32 touch-manipulation items-center justify-center rounded-lg border bg-muted/40 px-1 py-3 transition hover:bg-muted active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className={`cash-note cash-note-${note.style}`}><span>{note.label}</span><span aria-hidden="true" className="cash-note-symbol">€</span></span></button>)}
                  </div></div>
                </div>
              </div>
            </div>}
          </div>
        </section>

        <section className="xl:sticky xl:top-24">
          <Card className="overflow-hidden">
            <CardHeader className="border-b bg-card"><div className="flex items-center justify-between"><CardTitle>Current sale</CardTitle><div className="flex items-center gap-3"><span className="text-sm text-muted-foreground">{state.active_cart.lines.length} line{state.active_cart.lines.length === 1 ? '' : 's'}</span><Button variant="outline" className="h-11 touch-manipulation px-3" onClick={() => void undoLastCartEdit()} disabled={cartUndoStack.length === 0 || undoing} title="Undo last (Ctrl+Z / ⌘Z)" aria-keyshortcuts="Control+Z Meta+Z"><Undo2 size={16}/>Undo last</Button></div></div></CardHeader>
            <CardContent className="p-0">
              <div className="max-h-[38vh] min-h-24 overflow-y-auto">
                {state.active_cart.lines.length === 0 ? <div className="grid min-h-24 place-items-center p-4 text-center text-sm text-muted-foreground">Select a product or add a custom item to start.</div> : <ul className="divide-y">
                  {state.active_cart.lines.map(line => <li key={line.id} className="flex items-center gap-2 px-3 py-3 sm:gap-3 sm:px-4">
                    <div className="min-w-0 flex-1"><p className="truncate font-medium">{line.description}{line.kind === 'donation' && <span className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-xs text-violet-800">donation</span>}</p><p className="mt-1 text-sm text-muted-foreground">{formatMoney(line.unit_amount_cents)} each</p></div>
                    {line.kind !== 'donation' && <div className="flex items-center gap-1"><Button aria-label={`Decrease ${line.description}`} size="icon" variant="ghost" className="h-11 w-11 touch-manipulation" onClick={() => void changeQuantity(line, -1)}><Minus size={17}/></Button><span className="w-7 text-center text-sm tabular-nums">{line.quantity}</span><Button aria-label={`Increase ${line.description}`} size="icon" variant="ghost" className="h-11 w-11 touch-manipulation" onClick={() => void changeQuantity(line, 1)}><Plus size={17}/></Button></div>}
                    <span className="w-20 text-right font-semibold tabular-nums">{formatMoney(line.line_total_cents)}</span>
                    <Button aria-label={`Remove ${line.description}`} size="icon" variant="ghost" className="h-11 w-11 touch-manipulation text-muted-foreground hover:text-destructive" onClick={() => void removeLine(line)}><Trash2 size={18}/></Button>
                  </li>)}
                </ul>}
              </div>
              <div className="space-y-2 border-t bg-muted/30 p-4">
                <div className="flex items-center justify-between border-t pt-2"><div className="flex items-center gap-1"><span className="font-semibold">Cash amount due</span><Button type="button" aria-label="Show chargeable total and donations" title="Show chargeable total and donations" size="icon" variant="ghost" className="h-9 w-9 touch-manipulation text-muted-foreground" onClick={() => setSaleDetailsOpen(true)}><Info size={17}/></Button></div><span className="text-4xl font-bold tabular-nums">{formatMoney(sums.due)}</span></div>
                <div className="grid gap-2 pt-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-3"><div className="flex min-w-0 items-center justify-start gap-2"><label htmlFor="received" className="text-sm text-muted-foreground">Amount received <kbd className="keyboard-shortcut ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">F2</kbd></label><Button type="button" size="icon" variant={cashDenominationsOpen ? 'secondary' : 'outline'} aria-label={cashDenominationsOpen ? 'Close quick cash input' : 'Open quick cash input'} aria-pressed={cashDenominationsOpen} title={cashDenominationsOpen ? 'Close quick cash input' : 'Open quick cash input'} data-cash-toggle className="h-12 w-12 shrink-0 touch-manipulation" onClick={() => setCashDenominationsOpen(open => !open)}><Banknote size={20}/></Button></div><div className="relative w-full sm:w-36"><Input ref={receivedInputRef} id="received" inputMode="decimal" placeholder="0,00" aria-keyshortcuts="F2" className="h-11 w-full pl-10 text-right tabular-nums" value={received} onFocus={() => setCashDenominationsOpen(true)} onBlur={event => { if (!(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('[data-cash-denominations], [data-cash-toggle]'))) setCashDenominationsOpen(false); }} onChange={event => setReceived(event.target.value)}/>{received !== '' && <button type="button" aria-label="Clear amount received" title="Clear amount received" onPointerDown={event => event.preventDefault()} onClick={() => { setReceived(''); receivedInputRef.current?.focus(); }} className="absolute left-1 top-1/2 grid h-8 w-8 -translate-y-1/2 touch-manipulation place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X size={15}/></button>}</div></div>
                {received !== '' && <div aria-live="polite" className={`flex justify-between rounded-md p-2 text-sm font-semibold ${receivedCents === null || (change ?? 0) < 0 ? 'bg-destructive/10 text-destructive' : 'bg-emerald-100 text-emerald-900'}`}><span>{receivedCents === null ? 'Enter a valid amount' : change! < 0 ? 'Insufficient amount' : 'Change due'}</span><span>{receivedCents !== null && formatMoney(change!)}</span></div>}
                {receivedCents !== null && change !== null && change > 0 && <Button type="button" variant="outline" disabled={donatingChange} className="h-12 w-full touch-manipulation border-emerald-700/40 bg-emerald-50 text-emerald-950 hover:bg-emerald-100" onClick={async () => {
                  if (donatingChangeRef.current) return;
                  donatingChangeRef.current = true;
                  setDonatingChange(true);
                  try {
                    await commitCartEdit(current => donateChange(current, state.active_cart.cart_uuid, receivedCents, sums.due, identityEmail));
                    setReceived(current => current === received ? '' : current);
                    setCashDenominationsOpen(false);
                    setStatus(`${formatMoney(change)} change added as a donation`);
                  } catch (error) { setStatus(`Donation was not saved: ${message(error)}`); }
                  finally { donatingChangeRef.current = false; setDonatingChange(false); }
                }}>Passt scho — {formatMoney(change)} als Spende</Button>}
                <div className="grid grid-cols-2 gap-2 pt-2"><Button className="h-12 touch-manipulation" variant="outline" onClick={() => void discardCart()} disabled={state.active_cart.lines.length === 0}>Verwerfen</Button><Button className="h-12 touch-manipulation" onClick={() => void saveSale()} disabled={state.active_cart.lines.length === 0}><ArrowDownToLine size={17}/> Speichern</Button></div>
                <div className="flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground"><p className="min-w-0" aria-live="polite">{status}</p><span className="shrink-0">Sale ID <span className="font-mono">{state.active_cart.cart_uuid.slice(0, 8)}</span></span></div>
              </div>
            </CardContent>
          </Card>
          <div className="mt-3 grid gap-2 rounded-lg border bg-card px-4 py-3 text-sm sm:grid-cols-2"><div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">Cash drawer balance</span><span className="font-semibold tabular-nums">{formatMoney(state.cash_balance_cents)}</span></div><div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">Earned today</span><span className="font-semibold tabular-nums">{formatMoney(takingsToday)}</span></div></div>
        </section>
      </div>}

      {view === 'products' && <section className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm font-medium text-primary">CONFIGURATION</p><h1 className="mt-1 text-2xl font-bold">Products</h1><p className="mt-1 text-muted-foreground">New products appear in checkout immediately. Reload checkout to pick up other catalog edits.</p></div><Button type="button" variant="outline" disabled={!user || !online} onClick={refreshProducts}><RefreshCw size={16}/>Refresh products</Button></div>
        <Card><CardHeader><CardTitle>{productDraft ? `Edit ${productDraft.name}` : 'Add product'}</CardTitle></CardHeader><CardContent><form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={saveProduct}>
          <label className="space-y-1 text-sm">Name<Input required value={productForm.name} onChange={event => setProductForm({ ...productForm, name: event.target.value })}/></label>
          <label className="space-y-1 text-sm">Display label (optional)<Input value={productForm.display_name} onChange={event => setProductForm({ ...productForm, display_name: event.target.value })}/></label>
          <label className="space-y-1 text-sm">Price (EUR)<Input inputMode="decimal" required placeholder="4,00" value={productForm.price} onChange={event => setProductForm({ ...productForm, price: event.target.value })}/></label>
          <label className="space-y-1 text-sm">Order<Input type="number" min="0" step="1" value={productForm.position} onChange={event => setProductForm({ ...productForm, position: event.target.value })}/></label>
          <label className="space-y-1 text-sm">Tile color (300)<select value={productForm.color} onChange={event => setProductForm({ ...productForm, color: event.target.value as ProductColor })} className="h-10 w-full rounded-md border bg-background px-3 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{productColors.map(color => <option key={color} value={color}>{color}</option>)}</select><span aria-hidden="true" className="mt-1 block h-6 rounded border" style={{ backgroundColor: `var(--color-${productForm.color}-300)` }}/></label>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={productForm.enabled} onChange={event => setProductForm({ ...productForm, enabled: event.target.checked })}/> Active</label>
          <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-5"><Button type="submit" disabled={!user || !online || savingProduct}>{productDraft ? 'Save changes' : 'Create product'}</Button>{productDraft && <Button type="button" variant="outline" disabled={savingProduct} onClick={() => { setProductDraft(null); setProductForm({ ...initialProductForm, position: String(managedProducts.length + 1) }); }}>Cancel</Button>}</div>
          {productError && <p role="alert" className="text-sm text-destructive sm:col-span-2 lg:col-span-5">{productError}</p>}
        </form></CardContent></Card>
        <Card><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b bg-muted/50"><tr><th className="p-4">Product</th><th className="p-4">Price</th><th className="p-4">Order</th><th className="p-4">Status</th><th className="p-4"/></tr></thead><tbody>{managedProducts.map(product => <tr key={product.id} className="border-b last:border-0"><td className="p-4 font-medium">{product.name}{product.display_name && <span className="block text-xs text-muted-foreground">{product.display_name}</span>}</td><td className="p-4 tabular-nums">{formatMoney(product.price_cents)}</td><td className="p-4">{product.position}</td><td className="p-4"><span className={product.enabled ? 'text-emerald-700' : 'text-muted-foreground'}>{product.enabled ? 'Active' : 'Inactive'}</span></td><td className="p-4 text-right"><Button size="sm" variant="outline" onClick={() => editProduct(product)}>Edit</Button></td></tr>)}</tbody></table></div></Card>
      </section>}

      {view === 'ledger' && <section className="mx-auto max-w-5xl space-y-5">
        <div><p className="text-sm font-medium text-primary">CASH DRAWER</p><h1 className="mt-1 text-2xl font-bold">Balance & audit</h1><p className="mt-1 text-muted-foreground">Ledger entries are stored locally in this browser profile.</p></div>
        <Card><CardContent className="flex flex-wrap items-center justify-between gap-4 p-6"><div className="grid gap-4 sm:grid-cols-2"><div><p className="text-sm text-muted-foreground">Current balance</p><p className="mt-1 text-3xl font-bold tabular-nums">{formatMoney(state.cash_balance_cents)}</p></div><div><p className="text-sm text-muted-foreground">Earned today</p><p className="mt-1 text-3xl font-bold tabular-nums">{formatMoney(takingsToday)}</p></div></div><div className="flex gap-2"><Button variant="outline" onClick={() => openAmountDialog('manual-set')}>Set balance</Button><Button variant="outline" onClick={() => openAmountDialog('manual-subtract')}>Subtract</Button></div></CardContent></Card>
        <Card><CardHeader><CardTitle>Drawer history</CardTitle></CardHeader><CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-y bg-muted/50"><tr><th className="p-3">Time</th><th className="p-3">Reason</th><th className="p-3">Operator</th><th className="p-3 text-right">Change</th><th className="p-3 text-right">Balance</th></tr></thead><tbody>{[...state.ledger].reverse().map(entry => <tr key={entry.id} className="border-b last:border-0"><td className="whitespace-nowrap p-3">{new Date(entry.created_at).toLocaleString()}</td><td className="p-3">{entry.reason.replaceAll('_', ' ')}</td><td className="p-3">{entry.email ?? '—'}</td><td className={`p-3 text-right tabular-nums ${entry.delta_cents < 0 ? 'text-destructive' : 'text-emerald-700'}`}>{entry.delta_cents > 0 ? '+' : ''}{formatMoney(entry.delta_cents)}</td><td className="p-3 text-right tabular-nums">{formatMoney(entry.resulting_balance_cents)}</td></tr>)}</tbody></table>{state.ledger.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">No drawer activity yet.</p>}</div></CardContent></Card>
        {state.pending.length > 0 && <Card><CardHeader><div className="flex items-center justify-between gap-3"><CardTitle>Invoice upload queue</CardTitle><Button size="sm" variant="outline" disabled={!online || !user} onClick={() => void tryUpload(state)}>Retry uploads</Button></div></CardHeader><CardContent><ul className="space-y-2">{state.pending.map(item => <li key={item.snapshot.cart_uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm"><span><span className="font-mono">{item.snapshot.cart_uuid.slice(0, 8)}</span><span className="ml-3">{item.status === 'blocked' ? 'Blocked' : 'Waiting to upload'}</span>{item.message && <span className="ml-2 text-destructive">{item.message}</span>}</span><span>{formatMoney(item.snapshot.chargeable_total_cents)} chargeable</span></li>)}</ul></CardContent></Card>}
      </section>}
    </main>
    {view !== 'checkout' && <footer className="mx-auto max-w-[1760px] px-4 pb-6 text-xs text-muted-foreground lg:px-6">{status}</footer>}

    <Dialog open={dialogMode !== null} onOpenChange={open => { if (!open) setDialogMode(null); }} title={dialogTitle}>
      <form onSubmit={submitAmount} className="space-y-4">
        <label htmlFor="dialog-amount" className="block text-sm text-muted-foreground">{dialogMode === 'manual-set' ? 'New signed drawer balance' : dialogMode === 'manual-subtract' ? 'Amount to subtract' : 'Amount in EUR'}</label>
        <Input id="dialog-amount" autoFocus inputMode="decimal" placeholder={dialogMode === 'manual-set' ? '-2,50' : '2,50'} value={dialogAmount} onChange={event => { setDialogAmount(event.target.value); setDialogError(''); }}/>
        {dialogError && <p role="alert" className="text-sm text-destructive">{dialogError}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => setDialogMode(null)}>Cancel</Button><Button type="submit">Confirm</Button></div>
      </form>
    </Dialog>
    <Dialog open={saleDetailsOpen} onOpenChange={setSaleDetailsOpen} title="Sale total details">
      <div className="space-y-3">
        <div className="flex justify-between text-sm"><span className="text-muted-foreground">Chargeable total</span><span className="font-medium tabular-nums">{formatMoney(sums.chargeable)}</span></div>
        <div className="flex justify-between text-sm"><span className="text-muted-foreground">Donations</span><span className="font-medium tabular-nums">{formatMoney(sums.donations)}</span></div>
      </div>
    </Dialog>
  </div>;
}

function parseSignedCurrency(value: string): number | null {
  const normalized = value.trim().replace(/[−]/g, '-');
  const negative = normalized.startsWith('-');
  const amount = parseCurrencyToCents(negative ? normalized.slice(1) : normalized, true);
  if (amount === null) return null;
  const signed = negative ? -amount : amount;
  return Number.isSafeInteger(signed) ? signed : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
