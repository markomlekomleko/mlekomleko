"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchJson, minimumUnits, type CartItem } from "../lib/frontend";

const STORAGE_KEY = "mleko-i-mleko-cart-v2";

/** A delivery city with its next open deliveries, computed on the server (upcomingCutoffs). */
type DeliverySlot = { date: string; weekday: number; cutoffAt: string };
type DeliveryCityOption = { city: string; slots: DeliverySlot[] };
const NO_CITIES: DeliveryCityOption[] = [];

type CartContextValue = {
  items: CartItem[];
  ready: boolean;
  count: number;
  promoCode: string;
  setPromoCode: (value: string) => void;
  addItem: (item: Omit<CartItem, "key">) => void;
  addItems: (items: Array<Omit<CartItem, "key">>) => void;
  updateItem: (key: string, changes: Partial<Omit<CartItem, "key">>) => void;
  removeItem: (key: string) => void;
  clearCart: () => void;
  deliveryCities: DeliveryCityOption[];
  /** Null until the customer picks a city; no delivery date may be shown before that. */
  deliveryCity: string | null;
  setDeliveryCity: (city: string) => void;
  /** Open deliveries of the chosen city, and the one that applies (picked, or the nearest). */
  deliverySlots: DeliverySlot[];
  deliverySlot: DeliverySlot | null;
  /** Only a date the customer picked; without one the server chooses the nearest. */
  requestedDeliveryDate: string | undefined;
  setDeliveryDate: (date: string) => void;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
};

const CartContext = createContext<CartContextValue | null>(null);

/** Only the weekly rhythm is sold now: a saved biweekly line becomes weekly (merged with an equal line). */
function weeklyOnly(saved: CartItem[]): CartItem[] {
  const merged = new Map<string, CartItem>();
  for (const raw of saved) {
    const item = raw.purchaseType === "subscription" && raw.cadence !== "weekly" ? { ...raw, cadence: "weekly" as const } : raw;
    const key = itemKey(item);
    const previous = merged.get(key);
    merged.set(key, previous ? { ...previous, quantity: Math.min(99, previous.quantity + item.quantity) } : { ...item, key });
  }
  return [...merged.values()];
}

function itemKey(item: Pick<CartItem, "productId" | "purchaseType" | "cadence">) {
  return `${item.productId}:${item.purchaseType}:${item.cadence ?? "once"}`;
}

export function CartProvider({ children, deliveryCities = NO_CITIES }: { children: ReactNode; deliveryCities?: DeliveryCityOption[] }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [promoCode, setPromoCodeState] = useState("");
  const [ready, setReady] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [savedCity, setSavedCity] = useState<string | null>(null);
  const [savedDate, setSavedDate] = useState("");
  const [now, setNow] = useState<number | null>(null);

  // A page left open past a change deadline must stop offering that delivery.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, []);

  const cityOption = deliveryCities.find((option) => option.city === savedCity);
  const deliveryCity = cityOption?.city ?? null;
  const deliverySlots = useMemo(
    () => (cityOption?.slots ?? []).filter((slot) => now === null || Date.parse(slot.cutoffAt) > now),
    [cityOption, now],
  );
  const pickedSlot = deliverySlots.find((slot) => slot.date === savedDate);
  const deliverySlot = pickedSlot ?? deliverySlots[0] ?? null;
  const requestedDeliveryDate = pickedSlot?.date;

  useEffect(() => {
    queueMicrotask(() => {
      void (async () => {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved) {
          try {
            const parsed = JSON.parse(saved) as { items?: CartItem[]; promoCode?: string; deliveryCity?: string | null; deliveryDate?: string } | CartItem[];
            if (Array.isArray(parsed)) setItems(weeklyOnly(parsed));
            else {
              if (Array.isArray(parsed.items)) setItems(weeklyOnly(parsed.items));
              if (typeof parsed.promoCode === "string") setPromoCodeState(parsed.promoCode);
              if (typeof parsed.deliveryCity === "string") setSavedCity(parsed.deliveryCity);
              if (typeof parsed.deliveryDate === "string") setSavedDate(parsed.deliveryDate);
            }
          } catch {
            window.localStorage.removeItem(STORAGE_KEY);
          }
        }

        try {
          const recoveryId = new URLSearchParams(window.location.search).get("recover");
          if (recoveryId) {
            const recovered = await fetchJson<{ items: Array<Omit<CartItem, "key">>; promoCode?: string | null }>(`/api/cart/recovery?cartId=${encodeURIComponent(recoveryId)}`);
            setItems(recovered.items.map((item) => ({ ...item, key: itemKey(item) })));
            setPromoCodeState(recovered.promoCode ?? "");
          }
        } catch {
          // Neispravan link za oporavak ne sme da obriše postojeću lokalnu korpu.
        } finally {
          setReady(true);
        }
      })();
    });
  }, []);

  useEffect(() => {
    if (ready) window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ items, promoCode, deliveryCity: savedCity, deliveryDate: savedDate }));
  }, [items, promoCode, savedCity, savedDate, ready]);

  const setPromoCode = useCallback((value: string) => {
    setPromoCodeState(value.toUpperCase().replace(/\s+/g, "").slice(0, 40));
  }, []);

  function mergeInto(current: CartItem[], newItem: Omit<CartItem, "key">) {
    const key = itemKey(newItem);
    const existing = current.find((item) => item.key === key);
    if (existing) {
      return current.map((item) =>
        item.key === key
          ? { ...item, quantity: item.quantity + newItem.quantity }
          : item,
      );
    }
    return [...current, { ...newItem, key }];
  }

  const addItem = useCallback((newItem: Omit<CartItem, "key">) => {
    setItems((current) => mergeInto(current, newItem));
  }, []);

  /** Bundles add every line or none, so a half-added package can never reach the cart. */
  const addItems = useCallback((newItems: Array<Omit<CartItem, "key">>) => {
    if (!newItems.length) return;
    setItems((current) => newItems.reduce(mergeInto, current));
  }, []);

  const updateItem = useCallback(
    (key: string, changes: Partial<Omit<CartItem, "key">>) => {
      setItems((current) => {
        const source = current.find((item) => item.key === key);
        if (!source) return current;
        const updated = {
          ...source,
          ...changes,
          quantity: Math.max(minimumUnits(source.unit), Number(changes.quantity ?? source.quantity)),
        };
        const nextKey = itemKey(updated);
        const withoutSource = current.filter((item) => item.key !== key);
        const duplicate = withoutSource.find((item) => item.key === nextKey);
        if (duplicate) {
          return withoutSource.map((item) =>
            item.key === nextKey
              ? { ...item, quantity: item.quantity + updated.quantity }
              : item,
          );
        }
        return current.map((item) =>
          item.key === key ? { ...updated, key: nextKey } : item,
        );
      });
    },
    [],
  );

  const removeItem = useCallback((key: string) => {
    setItems((current) => current.filter((item) => item.key !== key));
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
    setPromoCodeState("");
    setSavedDate("");
  }, []);

  const setDeliveryCity = useCallback((city: string) => {
    setSavedCity(city);
    setSavedDate("");
  }, []);

  const openDrawer = useCallback(() => setDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const value = useMemo(
    () => ({
      items,
      ready,
      count: items.reduce((sum, item) => sum + item.quantity, 0),
      promoCode,
      setPromoCode,
      addItem,
      addItems,
      updateItem,
      removeItem,
      clearCart,
      deliveryCities,
      deliveryCity,
      setDeliveryCity,
      deliverySlots,
      deliverySlot,
      requestedDeliveryDate,
      setDeliveryDate: setSavedDate,
      drawerOpen,
      openDrawer,
      closeDrawer,
    }),
    [items, promoCode, ready, addItem, addItems, updateItem, removeItem, clearCart, setPromoCode, deliveryCities, deliveryCity, setDeliveryCity, deliverySlots, deliverySlot, requestedDeliveryDate, drawerOpen, openDrawer, closeDrawer],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) throw new Error("useCart mora biti korišćen unutar CartProvider-a.");
  return context;
}
