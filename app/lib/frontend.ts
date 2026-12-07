import { cowMilkPhoto, goatMilkPhoto, isBundledMilkImage, milkKind, storefrontMilkImage } from "./milk-media";
import { intlLocales, type Locale } from "./i18n/routing";
export type PurchaseType = "one_time" | "subscription";
export type DeliveryCadence = "weekly" | "biweekly";

export type Product = {
  gallery?: string[]; ingredients?: string; allergens?: string; nutrition?: Record<string,string>; inventoryEnabled?: boolean; salePriceMinor?: number | null; saleSubscriptionPriceMinor?: number | null; saleStartsAt?: string | null; saleEndsAt?: string | null;
  id: string;
  slug: string;
  name: string;
  description: string;
  shortDescription: string;
  category: string;
  unit: string;
  priceRsd: number;
  costRsd?: number;
  packagingCostRsd?: number;
  fiscalTaxLabel?: string | null;
  badiSku?: number | null;
  subscriptionPriceRsd: number;
  compareAtPriceRsd: number | null;
  imageUrl: string;
  imageAlt: string;
  badge: string;
  origin: string;
  isFeatured: boolean;
  allowSubscription: boolean;
  isDemo: boolean;
  sortOrder: number;
  seoTitle: string;
  seoDescription: string;
  available: boolean;
};

export type BundleOffer = {
  id: string;
  slug: string;
  eyebrow: string;
  name: string;
  description: string;
  isFeatured: boolean;
  isActive: boolean;
  /** Every line is a product on sale, bought the way the line says. */
  available: boolean;
  sortOrder: number;
  /** At least one line is a weekly subscription; the package can then also be bought once. */
  offersSubscription: boolean;
  /** Deliveries in a prepaid subscription package (4). */
  packageDeliveries: number;
  /** Products of the first delivery as the lines are defined, without delivery. */
  perDeliveryMinor: number;
  /** Products when every line is bought once, without delivery. */
  oneTimeMinor: number;
  /** Products of the whole prepaid package (subscription lines × deliveries), without delivery. */
  subscriptionPackageMinor: number | null;
  lines: Array<{
    id: string;
    productId: string;
    slug: string;
    productName: string;
    unitLabel: string;
    quantity: number;
    purchaseType: PurchaseType;
    cadence: DeliveryCadence | null;
    unitPriceMinor: number;
    oneTimeUnitPriceMinor: number;
    subscriptionUnitPriceMinor: number | null;
  }>;
};

export type StorefrontSettings = {
  /** Built-in delivery cities plus the ones added in the admin. */
  deliveryCities?: string[];
  originCowImageUrl?: string;
  originGoatImageUrl?: string;
  storeName: string;
  announcementEnabled: boolean;
  announcementText: string;
  announcementLinkLabel: string;
  announcementUrl: string;
  heroEyebrow: string;
  heroTitle: string;
  heroSubtitle: string;
  heroPrimaryLabel: string;
  heroPrimaryUrl: string;
  heroSecondaryLabel: string;
  heroSecondaryUrl: string;
  serviceAreaTitle: string;
  serviceAreaNote: string;
  deliveryFeeMinor: number;
  freeDeliveryThresholdMinor: number;
  routeCapacity: number;
  guaranteeTitle: string;
  guaranteeText: string;
  trustItems: string[];
  storeDemoMode: boolean;
};

export type DeliverySchedule = {
  city: string;
  weekdays: number[];
  dates: string[];
  cutoffHours: number;
};

export type DeliveryWindow = {
  deliveryFeeMinor?: number;
  freeDeliveryThresholdMinor?: number;
  deliveryDate: string;
  billingMonth: string;
  deliveryLocalTime: string;
  cutoffAt: string;
  cutoffHours: number;
  remainingOccurrences: {
    weekly: number;
    biweekly: number;
  };
};

export type CartQuote = {
  deliverySlots?: {id:string;label:string;capacity:number}[]; minimumOrderMinor?: number; minimumOrderMet?: boolean;
  lines: Array<{
    productId: string;
    productName: string;
    unitLabel: string;
    unitPriceMinor: number;
    quantity: number;
    purchaseType: PurchaseType;
    cadence: DeliveryCadence | null;
    occurrences: number;
    deliveryDates: string[];
    lineTotalMinor: number;
  }>;
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number;
  deliveryFeePerOccurrenceMinor?: number;
  deliveryOccurrences?: number;
  totalMinor: number;
  promoCode: string | null;
  currency: "RSD";
  deliveryDate: string;
  cutoffAt: string;
  serviceable?: boolean;
  freeDeliveryThresholdMinor: number;
  freeDeliveryRemainingMinor: number;
  recommendedAddons: Product[];
};

export type CartItem = {
  key: string;
  productId: string;
  slug: string;
  name: string;
  unit: string;
  unitPriceRsd: number;
  purchaseType: PurchaseType;
  cadence?: DeliveryCadence;
  quantity: number;
};

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? (value as UnknownRecord) : {};
}

function textValue(...values: unknown[]) {
  const value = values.find((item) => typeof item === "string" && item.trim());
  return typeof value === "string" ? value : "";
}

function numberValue(...values: unknown[]) {
  const value = values.find(
    (item) => typeof item === "number" || (typeof item === "string" && item.trim()),
  );
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function normalizeProduct(value: unknown): Product {
  const item = record(value);
  const name = textValue(item.name, item.title, "Proizvod");
  const id = textValue(item.id, item.productId, item.product_id, item.slug, name);
  const slug = textValue(
    item.slug,
    id,
    name
      .toLocaleLowerCase("sr-Latn")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, ""),
  );
  const directPrice = numberValue(
    item.priceRsd,
    item.price_rsd,
    item.price,
    item.priceInRsd,
  );
  const minorPrice = numberValue(item.priceMinor, item.price_minor);
  const costMinor = numberValue(item.costMinor, item.cost_minor);
  const packagingCostMinor = numberValue(item.packagingCostMinor, item.packaging_cost_minor);
  const priceRsd = directPrice || minorPrice / 100;
  const directSubscriptionPrice = numberValue(
    item.subscriptionPriceRsd,
    item.subscription_price_rsd,
    item.subscriptionPrice,
  );
  const minorSubscriptionPrice = numberValue(
    item.subscriptionPriceMinor,
    item.subscription_price_minor,
  );
  const compareAtMinor = numberValue(item.compareAtPriceMinor, item.compare_at_price_minor);

  const catalogImage = textValue(item.imageUrl, item.image_url);
  const kind = milkKind({ slug, name });
  const bundledPhoto = kind === "goat" ? goatMilkPhoto : kind === "cow" ? cowMilkPhoto : undefined;
  const imageUrl = kind === "goat" ? goatMilkPhoto.src : storefrontMilkImage(catalogImage) || bundledPhoto?.src || "";
  const uploadedGallery = Array.isArray(item.gallery)
    ? item.gallery.filter((url): url is string => typeof url === "string" && !isBundledMilkImage(url))
    : [];

  return {
    id,
    slug,
    name,
    description: textValue(item.description, item.longDescription, item.long_description),
    shortDescription: textValue(
      item.shortDescription,
      item.short_description,
      item.description,
      "Domaći proizvod iz naše ponude.",
    ),
    category: textValue(item.category, item.categoryName, item.category_name, "Ostalo"),
    unit: textValue(
      item.unit,
      item.unitLabel,
      item.unit_label,
      item.packageSize,
      item.package_size,
      "kom",
    ),
    priceRsd,
    costRsd: costMinor / 100,
    packagingCostRsd: packagingCostMinor / 100,
    fiscalTaxLabel: textValue(item.fiscalTaxLabel, item.fiscal_tax_label) || null,
    badiSku: numberValue(item.badiSku, item.badi_sku) || null,
    subscriptionPriceRsd:
      directSubscriptionPrice || minorSubscriptionPrice / 100 || priceRsd,
    compareAtPriceRsd: compareAtMinor > 0 ? compareAtMinor / 100 : null,
    imageUrl,
    gallery: [...new Set([
      ...(bundledPhoto ? [bundledPhoto.src, ...bundledPhoto.gallery] : []),
      ...uploadedGallery,
    ])].filter((url) => url !== imageUrl),
    ingredients: textValue(item.ingredients), allergens: textValue(item.allergens), nutrition: item.nutrition && typeof item.nutrition === "object" ? item.nutrition as Record<string,string> : {}, inventoryEnabled: Boolean(item.inventoryEnabled), salePriceMinor: item.salePriceMinor == null ? null : Number(item.salePriceMinor), saleSubscriptionPriceMinor: item.saleSubscriptionPriceMinor == null ? null : Number(item.saleSubscriptionPriceMinor), saleStartsAt: typeof item.saleStartsAt === "string" ? item.saleStartsAt : null, saleEndsAt: typeof item.saleEndsAt === "string" ? item.saleEndsAt : null,
    imageAlt: bundledPhoto && imageUrl === bundledPhoto.src
      ? bundledPhoto.alt
      : imageUrl !== catalogImage
      ? `Fotografija proizvoda ${name}`
      : textValue(item.imageAlt, item.image_alt, `Fotografija proizvoda ${name}`),
    badge: textValue(item.badge),
    origin: textValue(item.origin),
    isFeatured: item.isFeatured === true || item.is_featured === 1,
    allowSubscription: item.allowSubscription !== false && item.allow_subscription !== 0,
    isDemo: item.isDemo === true || item.is_demo === 1,
    sortOrder: numberValue(item.sortOrder, item.sort_order),
    seoTitle: textValue(item.seoTitle, item.seo_title),
    seoDescription: textValue(item.seoDescription, item.seo_description),
    available:
      item.available !== false &&
      item.isAvailable !== false &&
      item.is_available !== false &&
      item.isActive !== false &&
      item.is_active !== false,
  };
}

export function unwrapList(payload: unknown, keys: string[]) {
  if (Array.isArray(payload)) return payload;
  const wrapper = record(payload);
  for (const key of keys) {
    const value = wrapper[key];
    if (Array.isArray(value)) return value;
  }
  const data = wrapper.data;
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    const nested = record(data);
    for (const key of keys) {
      const value = nested[key];
      if (Array.isArray(value)) return value;
    }
  }
  return [];
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly requestId?: string) {
    super(message);
    this.name = "ApiError";
  }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const body = record(payload);
    const nestedError = record(body.error);
    throw new ApiError(
      textValue(
        body.message,
        nestedError.message,
        body.error,
        `Zahtev nije uspeo (${response.status}).`,
      ),
      response.status,
      textValue(nestedError.code) || undefined,
      textValue(body.requestId, response.headers.get("x-request-id")) || undefined,
    );
  }

  return payload as T;
}

export const money = new Intl.NumberFormat("sr-Latn-RS", {
  style: "currency",
  currency: "RSD",
  maximumFractionDigits: 0,
});

export function formatMoney(value: number, locale: Locale = "sr-latn") {
  return (locale === "sr-latn" ? money : new Intl.NumberFormat(intlLocales[locale], { style: "currency", currency: "RSD", maximumFractionDigits: 0 })).format(Number.isFinite(value) ? value : 0);
}

export function formatDate(value: string | number | Date | undefined, locale: Locale = "sr-latn") {
  if (!value) return "Nije zakazano";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(intlLocales[locale], {
    timeZone: "Europe/Belgrade",
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(date).replace(/\.$/, ""); // Serbian dates end in "." — sentences add their own ("2026..").
}

/** Server-side `positiveInt(item.quantity, …, 100)` in server/commerce.ts is the real limit. */
export const MAX_QUANTITY = 100;

/**
 * Litres per selling unit, when the catalog unit label states a volume.
 * Returns null for units such as "500 g" or "kom" so nothing is ever labelled in
 * litres that the catalog does not actually sell in litres.
 */
export function litresPerUnit(unit: string): number | null {
  const match = /^\s*([\d]+(?:[.,][\d]+)?)\s*l\s*$/i.exec(unit);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Smallest number of units per delivery: milk is sold from two litres up. */
export function minimumUnits(unit: string): number {
  const litres = litresPerUnit(unit);
  return litres ? Math.max(1, Math.ceil(2 / litres)) : 1;
}

/** "2 L" when a unit is one litre, otherwise "2 × 500 g" so the unit stays honest. */
export function quantityLabel(quantity: number, unit: string) {
  const litres = litresPerUnit(unit);
  if (litres === 1) return `${quantity} L`;
  if (litres) return `${Number((quantity * litres).toFixed(2))} L`;
  return `${quantity} × ${unit}`;
}

/** Cut-off times carry a time of day, so never render them as a bare date. */
export function formatDateTime(value: string | number | Date | undefined, locale: Locale = "sr-latn") {
  if (!value) return "Nije zakazano";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(intlLocales[locale], {
    timeZone: "Europe/Belgrade",
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** Serbian counts: 1 jedinica, 2–4 jedinice, 5+ jedinica, with the teens exception. */
export function pluralUnits(count: number) {
  const abs = Math.abs(count);
  const last = abs % 10;
  const lastTwo = abs % 100;
  if (lastTwo >= 11 && lastTwo <= 14) return `${count} jedinica`;
  if (last === 1) return `${count} jedinica`;
  if (last >= 2 && last <= 4) return `${count} jedinice`;
  return `${count} jedinica`;
}

export function cadenceLabel(value?: DeliveryCadence | string) {
  return value === "biweekly" ? "Svake 2 nedelje" : "Svake nedelje";
}

export function statusLabel(value?: string) {
  const labels: Record<string, string> = {
    active: "Aktivna",
    paused: "Pauzirana",
    cancelled: "Otkazana",
    canceled: "Otkazana",
    skipped: "Preskočena",
    scheduled: "Zakazana",
    locked: "Zaključana",
    delivered: "Isporučena",
    pending: "Na čekanju",
    paid: "Plaćeno",
    planned: "Planirana",
    failed: "Neuspešno",
    refunded: "Refundirano",
    open: "Otvorena",
    completed: "Završena",
    out_for_delivery: "Na putu",
    // Fiscal receipts and refund requests
    issued: "Izdat",
    processing: "U obradi",
    requested: "Zatraženo",
    approved: "Odobreno",
    rejected: "Odbijeno",
    unknown: "Čeka proveru",
    // Staff roles
    owner: "Vlasnik",
    manager: "Menadžer",
    finance: "Finansije",
    driver: "Dostavljač",
  };
  return labels[value ?? ""] ?? value ?? "-";
}
