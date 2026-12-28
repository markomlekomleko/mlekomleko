import { reserveInventory } from "./inventory";
import { DEMO_CUSTOMER_EMAIL, DEMO_READ_ONLY_MESSAGE } from "./demo-identity";
import { serviceCity, assertSaleDate, selectSlot, slotGuard } from "./service-policy";
import { resolvePromotions, reservePromotions } from "./promotions";
import { effectivePrice } from "./product-details";
import { billingSnapshot } from "./address-snapshot";
import { createPackageStatements, openPackage, packageDates, packageOccurrences, packageProgress, packageSchedule, maximumPauseDate, scheduledDeliveryDateSql } from "./packages";
import { randomToken, sha256, stableJsonHash } from "./crypto";
import { DomainError, assertDomain, emailAddress, enumValue, optionalString, positiveInt, rejectCardData, requiredString } from "./domain";
import { assertCardPaymentAvailable, localPaymentGateway } from "./integrations";
import { audit, enqueue } from "./outbox";
import { ProductRow, publicProduct } from "./products";
import { all, batch, first, sqlPlaceholders, type SqlValue } from "./sql";
import { addLocalDays, assertBeforeCutoff, assertLocalDate, cutoffForDelivery, isCadenceDue, localDateAt, nextWeekday } from "./time";
import { getBusinessSettings, getNextDeliveryWindow, isServiceablePostalCode, deliveryWeekdaysForCity, deliveryCityForPostal, deliveryCityName, deliveryCityNames } from "./settings";
import { generateDelivery, lockOverdueDeliveries } from "./deliveries";
import { assertDeliveryEditable, deliveryDeadline } from "./delivery-cutoff";
import { purchaseAnalyticsEvent } from "./analytics";
import { sanitizeAnalyticsIdentity } from "../integrations/marketing-attribution.mjs";
import { mutationGuard } from "./mutation-guard";
import { checkoutReward, checkoutRewardStatements, getLoyalty } from "./loyalty";
import { customerSurcharges, packageDeliverySummary, quoteSurcharge, type SurchargeScope } from "./package-surcharges";

interface CustomerRow extends Record<string, unknown> {
  id: string; email: string; full_name: string; phone: string; address_line_1: string; address_line_2: string | null;
  city: string; postal_code: string; delivery_note: string | null; source_json: string;
}

interface SubscriptionRow extends Record<string, unknown> {
  id: string; customer_id: string; status: "active" | "paused" | "cancelled"; payment_method: "card" | "cash";
  payment_provider_ref: string | null;
  pause_until: string | null; next_delivery_date: string; started_at: string; cancelled_at: string | null; cancellation_reason: string | null;
  version: number;
}

interface SubscriptionItemRow extends Record<string, unknown> {
  id: string; subscription_id: string; product_id: string; product_name?: string; unit_label?: string; price_minor?: number;
  quantity: number; cadence: "weekly" | "biweekly"; cadence_anchor_date: string; status: "active" | "cancelled";
}

type CheckoutItemInput = {
  productId: string;
  quantity: number;
  purchaseType: "one_time" | "subscription";
  cadence: "weekly" | "biweekly" | null;
};

function parseCheckoutItems(value: unknown): CheckoutItemInput[] {
  assertDomain(Array.isArray(value) && value.length > 0 && value.length <= 50, "VALIDATION_ERROR", "items must contain 1-50 items.", 422, { field: "items" });
  return value.map((raw, index) => {
    assertDomain(raw && typeof raw === "object" && !Array.isArray(raw), "VALIDATION_ERROR", `items[${index}] is invalid.`, 422);
    const item = raw as Record<string, unknown>;
    const purchaseType = enumValue(item.purchaseType, `items[${index}].purchaseType`, ["one_time", "subscription"] as const);
    return {
      productId: requiredString(item.productId, `items[${index}].productId`, 100),
      quantity: positiveInt(item.quantity, `items[${index}].quantity`, 100),
      purchaseType,
      cadence: purchaseType === "subscription" ? weeklyCadence(item.cadence, `items[${index}].cadence`) : null,
    };
  });
}

export const QUANTITY_DECREASE_MESSAGE = "Već plaćena količina ne može da se smanji. Možeš samo da dodaš litre ili proizvode.";
export const WEEKLY_ONLY_MESSAGE = "Redovnu dostavu sada nudimo samo jednom nedeljno. Izaberi „Svake nedelje“.";

/** New subscriptions, checkouts and account additions are weekly only; existing biweekly ones keep running. */
export function weeklyCadence(value: unknown, field = "cadence"): "weekly" {
  const cadence = enumValue(value, field, ["weekly", "biweekly"] as const);
  assertDomain(cadence === "weekly", "CADENCE_UNAVAILABLE", WEEKLY_ONLY_MESSAGE, 422, { field, allowed: ["weekly"] });
  return cadence;
}

const ATTRIBUTION_KEYS = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"]);

export function sanitizeAttribution(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const candidates = new Map<string, unknown>(Object.entries(source));
  if (typeof source.query === "string") {
    const query = source.query.startsWith("?") ? source.query.slice(1) : source.query;
    for (const [key, child] of new URLSearchParams(query)) candidates.set(key, child);
  }
  const result: Record<string, unknown> = {};
  for (const [key, child] of candidates) {
    if (!ATTRIBUTION_KEYS.has(key) || typeof child !== "string") continue;
    const clean = child.trim().slice(0, 200);
    if (clean) result[key] = clean;
  }
  if (typeof source.referrer === "string") {
    try {
      const url = new URL(source.referrer);
      if (url.protocol === "http:" || url.protocol === "https:") result.referrer_host = url.hostname.toLowerCase().slice(0, 253);
    } catch { /* Invalid referrers are deliberately discarded. */ }
  }
  if (typeof source.landingPath === "string") {
    const path = source.landingPath.split(/[?#]/, 1)[0].slice(0, 200);
    if (/^\/[a-zA-Z0-9/_-]*$/.test(path)) result.landing_path = path;
  }
  const sanitizeTouch = (touch: unknown) => {
    if (!touch || typeof touch !== "object" || Array.isArray(touch)) return null;
    const row = touch as Record<string, unknown>;
    const parameters: Record<string, string> = {};
    if (row.parameters && typeof row.parameters === "object" && !Array.isArray(row.parameters)) {
      for (const [key, child] of Object.entries(row.parameters as Record<string, unknown>)) {
        if (ATTRIBUTION_KEYS.has(key) && typeof child === "string" && child.trim()) parameters[key] = child.trim().slice(0, 200);
      }
    }
    const clean: Record<string, unknown> = { parameters };
    if (typeof row.landingPath === "string") {
      const path = row.landingPath.split(/[?#]/, 1)[0].slice(0, 200);
      if (/^\/[a-zA-Z0-9/_-]*$/.test(path)) clean.landingPath = path;
    }
    if (typeof row.referrerHost === "string" && /^[a-z0-9.-]+$/i.test(row.referrerHost)) clean.referrerHost = row.referrerHost.toLowerCase().slice(0, 253);
    if (typeof row.capturedAt === "string" && !Number.isNaN(Date.parse(row.capturedAt))) clean.capturedAt = new Date(row.capturedAt).toISOString();
    return clean;
  };
  const firstTouch = sanitizeTouch(source.firstTouch);
  const lastTouch = sanitizeTouch(source.lastTouch);
  if (firstTouch && lastTouch) {
    result.firstTouch = firstTouch;
    result.lastTouch = lastTouch;
    Object.assign(result, (lastTouch.parameters as Record<string, string>) ?? {});
  }
  return result;
}

function productUnitPrice(product: ProductRow, purchaseType: "one_time" | "subscription") {
  return effectivePrice(product, purchaseType === "subscription");
}

type CheckoutReward = Awaited<ReturnType<typeof checkoutReward>>;

/** A reward reduces one delivery by its value when the order charges delivery; otherwise it is credited at use. */
function loyaltyDeduction(reward: CheckoutReward, deliveryFeeMinor: number) {
  return reward && deliveryFeeMinor >= reward.deliveryDiscountMinor ? reward.deliveryDiscountMinor : 0;
}

function loyaltyQuote(reward: CheckoutReward, deductedMinor: number) {
  return reward ? { rewardId: reward.id, deliveryDiscountMinor: reward.deliveryDiscountMinor, deductedNowMinor: deductedMinor, giftQuantity: reward.giftQuantity, giftProductName: reward.giftProductName } : null;
}

/** Milk is sold from two litres per delivery up (final spec, §5). Staff orders are exempt. */
export function assertMinimumLitres(unitLabel: string, quantity: number, minimumLitres: number) {
  const litres = /^\s*(\d+(?:[.,]\d+)?)\s*l\s*$/i.exec(unitLabel);
  assertDomain(!(minimumLitres > 0) || !litres || Number(litres[1].replace(",", ".")) * quantity >= minimumLitres, "MINIMUM_QUANTITY", `Najmanja količina je ${minimumLitres} litra po dostavi.`, 422);
}

export async function quoteCart(input: Record<string, unknown>, reward: CheckoutReward = null) {
  const items = parseCheckoutItems(input.items);
  const settings = await getBusinessSettings();
  const postalCode = optionalString(input.postalCode, "postalCode", 20);
  const city = optionalString(input.city, "city", 100);
  const serviceable = postalCode
    ? isServiceablePostalCode(settings, postalCode) && (!city || serviceCity(settings, city, postalCode) !== null)
    : city ? deliveryCityName(settings, city) !== null : undefined;
  // Route days follow the delivery city (named, or found from the postal code). An address
  // outside the zone gets an informational quote (serviceable: false) on any route day.
  const routeCity = serviceable === false ? "" : (city ? deliveryCityName(settings, city) : null) ?? (postalCode ? deliveryCityForPostal(settings, postalCode) : null) ?? "";
  const deliveryDate = input.deliveryDate == null ? (await getNextDeliveryWindow(new Date(), routeCity)).deliveryDate : assertLocalDate(input.deliveryDate);
  assertSaleDate(settings, deliveryDate);
  assertDomain(deliveryWeekdaysForCity(settings, routeCity).includes(new Date(`${deliveryDate}T12:00:00Z`).getUTCDay()), "INVALID_DELIVERY_DATE", "Izabrani datum nije dan dostave.", 422);
  // Same rule as checkout: the stored route deadline, and a route the admin locked early, are closed.
  const deadline = await deliveryDeadline(deliveryDate);
  assertBeforeCutoff(deadline.cutoffAt, deadline.locked ? "locked" : null);
  const productIds = [...new Set(items.map((item) => item.productId))];
  const rows = await all<ProductRow>(`SELECT * FROM products WHERE id IN (${sqlPlaceholders(productIds.length)}) AND is_active = 1`, ...productIds);
  const products = new Map(rows.map((row) => [row.id, row]));
  const lines = items.map((item) => {
    const product = products.get(item.productId);
    assertDomain(product, "PRODUCT_UNAVAILABLE", `Proizvod ${item.productId} nije dostupan.`, 409);
    assertDomain(item.purchaseType !== "subscription" || Boolean(product.allow_subscription), "SUBSCRIPTION_UNAVAILABLE", "Redovna dostava nije dostupna za ovaj proizvod.", 409);
    const deliveryDates = item.purchaseType === "subscription" ? packageDates(deliveryDate, item.cadence!, settings.holidays) : [deliveryDate];
    const occurrences = deliveryDates.length;
    const unitPriceMinor = productUnitPrice(product, item.purchaseType);
    return { ...item, productName: product.name, unitLabel: product.unit_label, unitPriceMinor, occurrences, deliveryDates, lineTotalMinor: unitPriceMinor * item.quantity * occurrences };
  });
  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0);
  const { code: promoCode, discountMinor } = await resolvePromotions(input.promoCodes ?? input.promoCode, subtotalMinor, typeof input.email === "string" ? input.email : undefined);
  const deliveryOccurrences = Math.max(...lines.map((line) => line.occurrences), 1);
  const deliveryFeeMinor = settings.deliveryFeeMinor > 0 && !(settings.freeDeliveryThresholdMinor > 0 && subtotalMinor >= settings.freeDeliveryThresholdMinor)
    ? settings.deliveryFeeMinor * deliveryOccurrences
    : 0;
  const recommendedRows = await all<ProductRow>(
    `SELECT * FROM products WHERE is_active = 1 ${productIds.length ? `AND id NOT IN (${sqlPlaceholders(productIds.length)})` : ""} ORDER BY (price_minor - cost_minor - packaging_cost_minor) DESC, is_featured DESC, sort_order ASC LIMIT 3`,
    ...productIds,
  );
  return {
    lines,
    minimumOrderMinor: settings.minimumOrderMinor, minimumOrderMet: subtotalMinor >= settings.minimumOrderMinor, deliverySlots: settings.deliverySlots,
    subtotalMinor,
    discountMinor,
    deliveryFeeMinor,
    deliveryFeePerOccurrenceMinor: settings.deliveryFeeMinor,
    deliveryOccurrences,
    loyalty: loyaltyQuote(reward, loyaltyDeduction(reward, deliveryFeeMinor)),
    totalMinor: subtotalMinor - discountMinor + deliveryFeeMinor - loyaltyDeduction(reward, deliveryFeeMinor),
    promoCode,
    currency: "RSD",
    deliveryDate,
    cutoffAt: deadline.cutoffAt,
    serviceable,
    freeDeliveryThresholdMinor: settings.freeDeliveryThresholdMinor,
    freeDeliveryRemainingMinor: settings.freeDeliveryThresholdMinor > subtotalMinor ? settings.freeDeliveryThresholdMinor - subtotalMinor : 0,
    recommendedAddons: recommendedRows.map((row) => publicProduct(row)),
  };
}

function orderNumber(hash: string): string {
  return `MM-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${hash.slice(0, 8).toUpperCase()}`;
}

export async function checkout(input: Record<string, unknown>, idempotencyKeyRaw: string | null, admin?: { notify: boolean }, session: { customerId: string; email: string } | null = null) {
  rejectCardData(input);
  const idempotencyKey = requiredString(idempotencyKeyRaw ?? input.idempotencyKey, "Idempotency-Key", 200);
  assertDomain(idempotencyKey.length >= 8, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key must contain at least 8 characters.", 422);
  const requestHash = await stableJsonHash(admin ? { input, admin } : input);
  const existing = await first<{ request_hash: string; response_json: string | null; status_code: number | null } & Record<string, unknown>>("SELECT request_hash, response_json, status_code FROM idempotency_keys WHERE namespace = 'checkout' AND key = ?", idempotencyKey);
  if (existing) {
    assertDomain(existing.request_hash === requestHash, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different checkout.", 409);
    assertDomain(existing.response_json, "CHECKOUT_IN_PROGRESS", "Checkout is still being processed.", 409);
    return { status: existing.status_code ?? 201, body: JSON.parse(existing.response_json) };
  }

  const customerInput = input.customer;
  assertDomain(customerInput && typeof customerInput === "object" && !Array.isArray(customerInput), "VALIDATION_ERROR", "customer is required.", 422);
  const customerData = customerInput as Record<string, unknown>;
  assertDomain(emailAddress(customerData.email) !== DEMO_CUSTOMER_EMAIL, "DEMO_READ_ONLY", DEMO_READ_ONLY_MESSAGE, 403);
  const customer = {
    email: emailAddress(customerData.email),
    fullName: requiredString(customerData.fullName, "customer.fullName", 160),
    phone: requiredString(customerData.phone, "customer.phone", 40),
    addressLine1: requiredString(customerData.addressLine1, "customer.addressLine1", 200),
    addressLine2: optionalString(customerData.addressLine2, "customer.addressLine2", 200),
    city: requiredString(customerData.city, "customer.city", 100),
    postalCode: requiredString(customerData.postalCode, "customer.postalCode", 20),
    deliveryNote: optionalString(customerData.deliveryNote ?? input.note, "customer.deliveryNote", 500),
  };
  const items = parseCheckoutItems(input.items);
  const paymentMethod = enumValue(input.paymentMethod, "paymentMethod", ["card", "cash"] as const);
  if (paymentMethod === "card") assertCardPaymentAvailable();
  const paymentToken = optionalString(input.paymentToken, "paymentToken", 300) ?? undefined;
  if (paymentMethod === "card") assertDomain(paymentToken, "PAYMENT_TOKEN_REQUIRED", "A provider paymentToken is required for card checkout. Raw card data is not accepted.", 422);
  if (paymentToken) assertDomain(!/^\d{12,19}$/.test(paymentToken.replace(/[ -]/g, "")), "CARD_DATA_REJECTED", "paymentToken looks like raw card data and was rejected.", 422);

  const settings = await getBusinessSettings();
  const normalizedCity = serviceCity(settings, customer.city, customer.postalCode);
  const addressError = normalizedCity ? null : "Adresa nije u zoni dostave.";
  assertDomain(!addressError, "DELIVERY_AREA_UNAVAILABLE", addressError ?? "Adresa nije u zoni dostave.", 422, { field: "customer.postalCode" });
  customer.city = normalizedCity!;
  assertDomain(isServiceablePostalCode(settings, customer.postalCode), "DELIVERY_AREA_UNAVAILABLE", "Dostava trenutno nije dostupna za uneti poštanski broj.", 422, { field: "customer.postalCode" });
  const deliveryDate = input.deliveryDate == null ? (await getNextDeliveryWindow(new Date(), customer.city)).deliveryDate : assertLocalDate(input.deliveryDate);
  assertSaleDate(settings, deliveryDate);
  assertDomain(deliveryWeekdaysForCity(settings, customer.city).includes(new Date(`${deliveryDate}T12:00:00Z`).getUTCDay()), "INVALID_DELIVERY_DATE", "Izabrani datum nije dan dostave.", 422);
  const cutoffAt = cutoffForDelivery(deliveryDate, settings.cutoffHours, settings.deliveryLocalTime);
  await assertDeliveryEditable(deliveryDate);

  const productIds = [...new Set(items.map((item) => item.productId))];
  const productRows = await all<ProductRow>(`SELECT * FROM products WHERE id IN (${sqlPlaceholders(productIds.length)}) AND is_active = 1`, ...productIds);
  const products = new Map(productRows.map((product) => [product.id, product]));
  for (const item of items) {
    const product = products.get(item.productId);
    assertDomain(product, "PRODUCT_UNAVAILABLE", `Proizvod ${item.productId} nije dostupan.`, 409, { productId: item.productId });
    assertDomain(item.purchaseType !== "subscription" || Boolean(product.allow_subscription), "SUBSCRIPTION_UNAVAILABLE", "Redovna dostava nije dostupna za ovaj proizvod.", 409, { productId: item.productId });    if (!admin) assertMinimumLitres(product.unit_label, item.quantity, Number(settings.minimumLitres) || 0);
  }

  const hasSubscription = items.some((item) => item.purchaseType === "subscription");
  const subtotalMinor = items.reduce((sum, item) => {
    const product = products.get(item.productId)!;
    const occurrences = item.purchaseType === "subscription" ? packageOccurrences(item.cadence!) : 1;
    return sum + productUnitPrice(product, item.purchaseType) * item.quantity * occurrences;
  }, 0);
  assertDomain(Number.isSafeInteger(subtotalMinor), "AMOUNT_OVERFLOW", "Order total is too large.", 422);
  assertDomain(subtotalMinor >= settings.minimumOrderMinor, "MINIMUM_ORDER", `Minimalna vrednost proizvoda je ${settings.minimumOrderMinor / 100} RSD.`, 422);
  const slot = await selectSlot(settings, deliveryDate, input.slotId);
  const { promos, code: promoCode, discountMinor } = await resolvePromotions(input.promoCodes ?? input.promoCode, subtotalMinor, customer.email);
  const deliveryOccurrences = Math.max(...items.map((item) => item.purchaseType === "subscription" ? packageOccurrences(item.cadence!) : 1), 1);
  const grossDeliveryFeeMinor = settings.deliveryFeeMinor > 0 && !(settings.freeDeliveryThresholdMinor > 0 && subtotalMinor >= settings.freeDeliveryThresholdMinor)
    ? settings.deliveryFeeMinor * deliveryOccurrences
    : 0;
  // Loyalty reward: validated against the signed-in account that places this very order.
  const reward = admin ? null : await checkoutReward(input.loyaltyRewardId, session, customer.email);
  const loyaltyDiscountMinor = loyaltyDeduction(reward, grossDeliveryFeeMinor);
  const deliveryFeeMinor = grossDeliveryFeeMinor - loyaltyDiscountMinor;
  const totalMinor = subtotalMinor - discountMinor + deliveryFeeMinor;
  const hash = await stableJsonHash({ namespace: "checkout", idempotencyKey });
  const orderId = `ord_${hash.slice(0, 32)}`;
  const subscriptionId = hasSubscription ? `sub_${hash.slice(0, 32)}` : null;
  const knownCustomer = await first<CustomerRow>("SELECT * FROM customers WHERE email = ?", customer.email);
  if (knownCustomer) await lockOverdueDeliveries(knownCustomer.id);
  const customerId = knownCustomer?.id ?? `cus_${(await stableJsonHash({ email: customer.email })).slice(0, 32)}`;
  const payment = await localPaymentGateway.authorize({ idempotencyKey, orderId, amountMinor: totalMinor, currency: "RSD", method: paymentMethod, paymentToken });
  assertDomain(payment.status !== "failed", "PAYMENT_FAILED", "Payment authorization failed.", 402);
  const now = new Date().toISOString();
  const paymentFeeMinor = paymentMethod === "card" ? Math.round(totalMinor * settings.paymentFeeBps / 10_000) : 0;
  const estimatedDeliveryCostMinor = settings.estimatedDeliveryCostMinor;
  const attribution = { ...sanitizeAttribution(input.attribution ?? input.source), consent: { analytics: input.analyticsConsent === true, marketing: input.marketingConsent === true }, ...(input.analyticsConsent === true ? { identity: sanitizeAnalyticsIdentity((input.attribution as Record<string, unknown> | undefined)?.identity) } : {}) };
  const eligibleConversionItems = !admin && !hasSubscription ? items.filter((item) => Boolean(products.get(item.productId)?.allow_subscription)) : [];
  const conversionToken = eligibleConversionItems.length ? randomToken() : null;
  const conversionTokenHash = conversionToken ? await sha256(conversionToken) : null;
  const conversionSavingMinor = eligibleConversionItems.reduce((sum, item) => {
    const product = products.get(item.productId)!;
    return sum + Math.max(0, product.price_minor - (product.subscription_price_minor ?? product.price_minor)) * item.quantity;
  }, 0);
  const response = {
    order: { id: orderId, orderNumber: orderNumber(hash), subtotalMinor, discountMinor, deliveryFeeMinor, totalMinor, promoCode, currency: "RSD", paymentStatus: payment.status, deliveryDate, ...(reward ? { loyalty: loyaltyQuote(reward, loyaltyDiscountMinor) } : {}) },
    subscription: subscriptionId ? { id: subscriptionId, status: "active", nextDeliveryDate: deliveryDate } : null,
    subscriptionOffer: conversionToken ? { token: conversionToken, eligibleItemCount: eligibleConversionItems.length, savingPerDeliveryMinor: conversionSavingMinor, expiresAt: new Date(Date.now() + 48 * 60 * 60_000).toISOString() } : null,
  };
  const statements: Array<{ sql: string; bindings?: SqlValue[] }> = [
    {
      sql: "INSERT INTO idempotency_keys (id, namespace, key, request_hash, response_json, status_code, expires_at) VALUES (?, 'checkout', ?, ?, ?, 201, ?)",
      bindings: [crypto.randomUUID(), idempotencyKey, requestHash, JSON.stringify(response), new Date(Date.now() + 7 * 86_400_000).toISOString()],
    },
    {
      sql: "INSERT INTO customers (id, email, full_name, phone, address_line_1, address_line_2, city, postal_code, delivery_note, source_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING",
      bindings: [customerId, customer.email, customer.fullName, customer.phone, customer.addressLine1, customer.addressLine2, customer.city, customer.postalCode, customer.deliveryNote, JSON.stringify(attribution), now, now],
    },
  ];
  if (subscriptionId) statements.push({ sql: "INSERT INTO subscriptions (id, customer_id, status, payment_method, payment_provider_ref, next_delivery_date, started_at, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)", bindings: [subscriptionId, customerId, paymentMethod, payment.providerReference, deliveryDate, now, now, now] });
  statements.push({
    sql: "INSERT INTO orders (id, order_number, customer_id, subscription_id, kind, payment_method, payment_provider_ref, payment_status, fulfillment_status, delivery_date, subtotal_minor, discount_minor, delivery_fee_minor, payment_fee_minor, estimated_delivery_cost_minor, credit_applied_minor, total_minor, promo_code, currency, customer_note, source_json, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?, 0, ?, ?, 'RSD', ?, ?, ?, ?, ?)",
    bindings: [orderId, response.order.orderNumber, customerId, subscriptionId, hasSubscription ? "subscription_invoice" : "one_time", paymentMethod, payment.providerReference, payment.status, deliveryDate, subtotalMinor, discountMinor, deliveryFeeMinor, paymentFeeMinor, estimatedDeliveryCostMinor, totalMinor, promoCode, customer.deliveryNote, JSON.stringify(attribution), idempotencyKey, now, now],
  });
  if (slot) {
    statements.push({ sql: "UPDATE orders SET slot_id = ? WHERE id = ?", bindings: [slot.id, orderId] });
    if (subscriptionId) statements.push({sql: "UPDATE subscriptions SET slot_id = ? WHERE id = ?",bindings:[slot.id,subscriptionId]});
    if (slot.capacity) { const capacityGuard = slotGuard(deliveryDate,slot); statements.push(capacityGuard.check,capacityGuard.cleanup); }
  }
  const billing = billingSnapshot(input.billing, customer);
  statements.push({ sql: "UPDATE orders SET shipping_json = ?, billing_json = ? WHERE id = ?", bindings: [JSON.stringify({...customer,deliverySlot:slot?.label??null}), JSON.stringify(billing), orderId] });
  if (subscriptionId) statements.push({ sql: "UPDATE subscriptions SET shipping_json = ?, billing_json = ? WHERE id = ?", bindings: [JSON.stringify({...customer,deliverySlot:slot?.label??null}), JSON.stringify(billing), subscriptionId] });
  for (const item of items) {
    const product = products.get(item.productId)!;
    const occurrences = item.purchaseType === "subscription" ? packageOccurrences(item.cadence!) : 1;
    const unitPriceMinor = productUnitPrice(product, item.purchaseType);
    statements.push({ sql: "INSERT INTO order_items (id, order_id, product_id, product_name, unit_label, quantity, unit_price_minor, unit_cost_minor, unit_packaging_cost_minor, total_cost_minor, line_total_minor, purchase_type, cadence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", bindings: [crypto.randomUUID(), orderId, product.id, product.name, product.unit_label, item.quantity, unitPriceMinor, product.cost_minor, product.packaging_cost_minor, (product.cost_minor + product.packaging_cost_minor) * item.quantity * occurrences, unitPriceMinor * item.quantity * occurrences, item.purchaseType, item.cadence] });
    if (item.purchaseType === "subscription") statements.push({ sql: "INSERT INTO subscription_items (id, subscription_id, product_id, quantity, cadence, cadence_anchor_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)", bindings: [crypto.randomUUID(), subscriptionId, product.id, item.quantity, item.cadence, deliveryDate, now, now] });
  }
  statements.push({sql: "UPDATE order_items SET fiscal_tax_label = (SELECT fiscal_tax_label FROM products WHERE products.id = order_items.product_id) WHERE order_id = ?", bindings: [orderId]});
  if (subscriptionId) statements.push(...createPackageStatements(orderId, subscriptionId, deliveryDate));
  if (reward && session) statements.push(...checkoutRewardStatements(reward, session.customerId, orderId, subscriptionId, loyaltyDiscountMinor));
  statements.push({ sql: "UPDATE deliveries SET generation_key = ? WHERE delivery_date = ? AND status = 'open'", bindings: [`changed:${crypto.randomUUID()}`, deliveryDate] });
  statements.push(...reservePromotions(promos, orderId, customerId));
  statements.push(...await reserveInventory(orderId, items.map(item => ({ productId: item.productId, quantity: item.quantity * (item.purchaseType === "subscription" ? packageOccurrences(item.cadence!) : 1), lastDate: item.purchaseType === "subscription" ? packageDates(deliveryDate,item.cadence!,settings.holidays).at(-1)! : deliveryDate }))));
  statements.push(audit(admin ? "admin" : "system", admin ? "admin-panel" : "checkout", "order.created", "order", orderId, null, response.order));
  statements.push(enqueue("order.created", "order", orderId, response));
  if (!admin || admin.notify) statements.push(enqueue("email.order_confirmation.requested", "order", orderId, response));
  statements.push(enqueue(payment.status === "paid" ? "payment.captured" : "payment.cash_due", "order", orderId, response.order));
  if (payment.status === "paid") {
    statements.push(enqueue("fiscal.receipt.requested", "order", orderId, response.order));
    statements.push(purchaseAnalyticsEvent(orderId, response.order.orderNumber, "checkout-capture"));
  }
  if (subscriptionId && (!admin || admin.notify)) statements.push(enqueue("subscription.activated", "subscription", subscriptionId, { ...response.subscription, cutoffAt }));
  if (conversionTokenHash) statements.push({ sql: "INSERT INTO order_conversion_tokens (id, order_id, token_hash, expires_at) VALUES (?, ?, ?, ?)", bindings: [crypto.randomUUID(), orderId, conversionTokenHash, response.subscriptionOffer!.expiresAt] });
  const recoveryCartId = optionalString(input.recoveryCartId, "recoveryCartId", 100);
  if (recoveryCartId) statements.push({ sql: "UPDATE abandoned_carts SET status = 'converted', converted_order_id = ?, updated_at = ? WHERE id = ?", bindings: [orderId, now, recoveryCartId] });
  await assertDeliveryEditable(deliveryDate);
  const guard = mutationGuard("NOT EXISTS (SELECT 1 FROM deliveries WHERE delivery_date = ? AND status != 'open')", [deliveryDate]);
  try {
    await batch([guard.check, ...statements, guard.cleanup]);
  } catch (error) {
    const replay = await first<{ request_hash: string; response_json: string | null; status_code: number | null } & Record<string, unknown>>("SELECT request_hash, response_json, status_code FROM idempotency_keys WHERE namespace = 'checkout' AND key = ?", idempotencyKey);
    if (replay?.request_hash === requestHash && replay.response_json) return { status: replay.status_code ?? 201, body: JSON.parse(replay.response_json) };
    // A parallel request with the same key but a different body committed first.
    assertDomain(!replay, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different checkout.", 409);
    if (promos.length) await resolvePromotions(promoCode, subtotalMinor, customer.email);
    throw error;
  }
  const openDelivery = await first<Record<string, unknown>>("SELECT id FROM deliveries WHERE delivery_date = ? AND status = 'open'", deliveryDate);
  if (openDelivery) await generateDelivery(deliveryDate, `checkout-refresh:${orderId}`);
  return { status: 201, body: response };
}

interface ConversionRow extends Record<string, unknown> {
  token_id: string;
  order_id: string;
  customer_id: string;
  payment_method: "card" | "cash";
  payment_provider_ref: string | null;
  delivery_date: string;
  expires_at: string;
  used_at: string | null;
}

export async function convertOrderToSubscription(input: Record<string, unknown>) {
  const token = requiredString(input.token, "token", 200);
  assertDomain(token.length >= 32, "INVALID_TOKEN", "Ponuda za redovnu dostavu nije važeća.", 401);
  const cadence = weeklyCadence(input.cadence ?? "weekly");
  const tokenHash = await sha256(token);
  const conversion = await first<ConversionRow>(
    `SELECT oct.id AS token_id, oct.order_id, oct.expires_at, oct.used_at, o.customer_id, o.payment_method, o.payment_provider_ref, o.delivery_date
     FROM order_conversion_tokens oct JOIN orders o ON o.id = oct.order_id WHERE oct.token_hash = ?`,
    tokenHash,
  );
  assertDomain(conversion && !conversion.used_at && Date.parse(conversion.expires_at) > Date.now(), "INVALID_TOKEN", "Ponuda je iskorišćena ili je istekla.", 401);
  if (conversion.payment_method === "card") assertDomain(conversion.payment_provider_ref, "PAYMENT_METHOD_UNAVAILABLE", "Kartica se ne može koristiti za redovnu dostavu.", 409);
  const sourceItems = await all<ProductRow & { order_quantity: number }>(
    `SELECT p.*, oi.quantity AS order_quantity FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ? AND oi.purchase_type = 'one_time' AND p.is_active = 1 AND p.allow_subscription = 1`,
    conversion.order_id,
  );
  assertDomain(sourceItems.length > 0, "SUBSCRIPTION_UNAVAILABLE", "U ovoj porudžbini nema proizvoda dostupnih za redovnu dostavu.", 409);
  const minimumLitres = Number((await getBusinessSettings()).minimumLitres) || 0;
  for (const item of sourceItems) assertMinimumLitres(item.unit_label, item.order_quantity, minimumLitres);
  const idHash = await stableJsonHash({ conversion: conversion.token_id });
  const subscriptionId = `sub_${idHash.slice(0, 32)}`;
  const nextDeliveryDate = addLocalDays(conversion.delivery_date, cadence === "weekly" ? 7 : 14);
  const now = new Date().toISOString();
  const statements: Array<{ sql: string; bindings?: SqlValue[] }> = [{
    sql: "INSERT INTO subscriptions (id, customer_id, status, payment_method, payment_provider_ref, next_delivery_date, started_at, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)",
    bindings: [subscriptionId, conversion.customer_id, conversion.payment_method, conversion.payment_provider_ref, nextDeliveryDate, now, now, now],
  }];
  statements.push({sql:"UPDATE subscriptions SET shipping_json=(SELECT shipping_json FROM orders WHERE id=?),billing_json=(SELECT billing_json FROM orders WHERE id=?) WHERE id=?",bindings:[conversion.order_id,conversion.order_id,subscriptionId]});
  sourceItems.forEach((item) => statements.push({
    sql: "INSERT INTO subscription_items (id, subscription_id, product_id, quantity, cadence, cadence_anchor_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)",
    bindings: [crypto.randomUUID(), subscriptionId, item.id, item.order_quantity, cadence, nextDeliveryDate, now, now],
  }));
  statements.push({ sql: "UPDATE order_conversion_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL", bindings: [now, conversion.token_id] });
  statements.push(audit("customer", conversion.customer_id, "order.converted_to_subscription", "subscription", subscriptionId, null, { sourceOrderId: conversion.order_id, cadence, nextDeliveryDate }));
  const conversionSettings = await getBusinessSettings();
  const conversionCutoffAt = cutoffForDelivery(nextDeliveryDate, conversionSettings.cutoffHours, conversionSettings.deliveryLocalTime);
  statements.push(enqueue("subscription.activated", "subscription", subscriptionId, { sourceOrderId: conversion.order_id, cadence, nextDeliveryDate, cutoffAt: conversionCutoffAt }));
  try {
    await batch(statements);
  } catch (error) {
    // A parallel request used the same offer first; its subscription stands and this one is refused.
    const used = await first<Record<string, unknown>>("SELECT id FROM order_conversion_tokens WHERE id = ? AND used_at IS NOT NULL", conversion.token_id);
    assertDomain(!used, "INVALID_TOKEN", "Ponuda je iskorišćena ili je istekla.", 401);
    throw error;
  }
  const { generateMonthlyBilling } = await import("./billing");
  await generateMonthlyBilling(nextDeliveryDate.slice(0, 7), `conversion-package:${subscriptionId}`, subscriptionId);
  return { subscription: { id: subscriptionId, status: "active", cadence, nextDeliveryDate, itemCount: sourceItems.length } };
}

export async function getAccount(customerId: string) {
  const customer = await first<CustomerRow>("SELECT * FROM customers WHERE id = ?", customerId);
  assertDomain(customer, "ACCOUNT_NOT_FOUND", "Customer account was not found.", 404);
  await lockOverdueDeliveries(customerId);
  const subscriptions = await all<SubscriptionRow>("SELECT * FROM subscriptions WHERE customer_id = ? ORDER BY created_at DESC", customerId);
  const items = subscriptions.length ? await all<SubscriptionItemRow>(`SELECT si.*, p.name AS product_name, p.unit_label, p.price_minor AS catalog_price_minor, p.subscription_price_minor, p.sale_subscription_price_minor, p.sale_starts_at, p.sale_ends_at, p.allow_subscription FROM subscription_items si JOIN products p ON p.id = si.product_id WHERE si.subscription_id IN (${sqlPlaceholders(subscriptions.length)}) ORDER BY si.created_at`, ...subscriptions.map((subscription) => subscription.id)) : [];
  // The same unit price the server charges for a surcharge (doplata), so the preview matches.
  for (const item of items) item.price_minor = effectivePrice({ ...item, price_minor: item.catalog_price_minor }, Boolean(item.allow_subscription));
  const orderRows = await all<Record<string, unknown> & { id: string }>(`SELECT o.id, o.order_number, o.kind, o.payment_method, o.payment_status, o.fulfillment_status, o.delivery_date, ${scheduledDeliveryDateSql("o")} AS scheduled_delivery_date, o.subtotal_minor, o.discount_minor, o.delivery_fee_minor, o.credit_applied_minor, o.total_minor, o.currency, o.source_json, o.created_at FROM orders o WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 50`, customerId);
  const surcharges = await customerSurcharges(customerId);
  // Orders are shown as base package, surcharge (doplata), add-on or one-time purchase with their payment.
  const orders = orderRows.map(({ source_json: source, ...order }) => {
    let type = "";
    try { type = String((JSON.parse(String(source ?? "{}")) as Record<string, unknown>).type ?? ""); } catch { /* legacy rows */ }
    const surcharge = surcharges.find((row) => row.order_id === order.id);
    const role = order.kind === "subscription_invoice" ? "package" : surcharge || type === "package_surcharge" ? "surcharge" : type === "next_delivery_addon" ? "addon" : order.kind === "one_time" ? "one_time" : "adjustment";
    return { ...order, role, surcharge: surcharge ? { scope: surcharge.scope, productName: surcharge.product_name, unitLabel: surcharge.unit_label, quantityPerDelivery: surcharge.quantity_per_delivery, deliveries: surcharge.deliveries, unitPriceMinor: surcharge.unit_price_minor, amountMinor: surcharge.amount_minor, deliveredUnits: surcharge.delivered_units } : null };
  });
  const oneTimeItems = await all<{ order_id: string; product_name: string; quantity: number; unit_label: string; delivery_date: string } & Record<string, unknown>>(
    `SELECT oi.order_id, oi.product_name, oi.quantity, oi.unit_label, o.delivery_date FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.customer_id = ? AND oi.purchase_type = 'one_time' AND o.kind IN ('one_time', 'subscription_invoice') AND o.fulfillment_status = 'planned' AND o.delivery_date >= ? ORDER BY o.delivery_date, oi.id`, customerId, localDateAt(),
  );
  const credits = await all<Record<string, unknown>>("SELECT id, subscription_id, order_id, amount_minor, reason, status, created_at FROM credits_ledger WHERE customer_id = ? ORDER BY created_at DESC", customerId);
  const addons = subscriptions.length ? await all<Record<string, unknown>>(
    `SELECT nda.id, nda.subscription_id, nda.product_id, nda.delivery_date, nda.quantity, nda.unit_price_minor, nda.order_id, nda.consumed_at, nda.cancelled_at, p.name AS product_name, p.unit_label, o.order_number, o.payment_status
     FROM next_delivery_addons nda JOIN products p ON p.id = nda.product_id LEFT JOIN orders o ON o.id = nda.order_id
     WHERE nda.subscription_id IN (${sqlPlaceholders(subscriptions.length)}) AND nda.consumed_at IS NULL AND nda.cancelled_at IS NULL ORDER BY nda.created_at`,
    ...subscriptions.map((subscription) => subscription.id),
  ) : [];
  const addonProducts = (await all<ProductRow>("SELECT * FROM products WHERE is_active = 1 ORDER BY (price_minor - cost_minor - packaging_cost_minor) DESC, sort_order")).map((product) => publicProduct(product));
  const settings = await getBusinessSettings();
  const windows = subscriptions.length ? await all<{ delivery_date: string; cutoff_at: string; locked_at: string | null } & Record<string, unknown>>(
    `SELECT delivery_date, cutoff_at, locked_at FROM deliveries WHERE delivery_date IN (${sqlPlaceholders(subscriptions.length)})`, ...subscriptions.map((subscription) => subscription.next_delivery_date),
  ) : [];
  const deliveryHistory = await all<{ id: string; date: string; status: string } & Record<string, unknown>>(
    `SELECT dord.id, d.delivery_date AS date, dord.status FROM delivery_orders dord
     JOIN deliveries d ON d.id = dord.delivery_id WHERE dord.customer_id = ? ORDER BY d.delivery_date DESC LIMIT 50`, customerId,
  );
  const historyItems = deliveryHistory.length ? await all<{ delivery_order_id: string } & Record<string, unknown>>(
    `SELECT delivery_order_id, product_name, unit_label, quantity, delivered_quantity, source_type FROM delivery_items WHERE delivery_order_id IN (${sqlPlaceholders(deliveryHistory.length)}) ORDER BY created_at`, ...deliveryHistory.map((delivery) => delivery.id),
  ) : [];
  const skips = await all<{ id: string; date: string } & Record<string, unknown>>(
    `SELECT sk.id, sk.delivery_date AS date FROM subscription_skips sk JOIN subscriptions s ON s.id = sk.subscription_id WHERE s.customer_id = ? ORDER BY sk.delivery_date DESC LIMIT 50`, customerId,
  );
  const purchasedLines = (await Promise.all(subscriptions.map(s => packageProgress(s.id)))).flat();
  const packageSummaries = new Map(await Promise.all(subscriptions.map(async (s) => [s.id, await packageDeliverySummary(s.id)] as const)));
  const loyalty = await getLoyalty(customerId);
  return {
    loyalty,
    customer: { id: customer.id, email: customer.email, fullName: customer.full_name, phone: customer.phone, addressLine1: customer.address_line_1, addressLine2: customer.address_line_2, city: customer.city, postalCode: customer.postal_code, deliveryNote: customer.delivery_note },
    subscriptions: subscriptions.map((subscription) => {
      const window = windows.find((entry) => entry.delivery_date === subscription.next_delivery_date);
      const cutoffAt = window?.cutoff_at ?? cutoffForDelivery(subscription.next_delivery_date, settings.cutoffHours, settings.deliveryLocalTime);
      const purchased = purchasedLines.filter(line => line.subscription_id === subscription.id && line.status === "open");
      const activeItems = purchased.length ? purchased.filter(line => line.purchase_type === "subscription").map(line => ({cadence_anchor_date: String(line.anchor_date), cadence: line.cadence as "weekly" | "biweekly"})) : items.filter((item) => item.subscription_id === subscription.id && item.status === "active");
      let afterSkipDate = addLocalDays(subscription.next_delivery_date, 7);
      for (let attempts = 0; attempts < 8 && activeItems.length && !activeItems.some((item) => isCadenceDue(item.cadence_anchor_date, afterSkipDate, item.cadence)); attempts += 1) afterSkipDate = addLocalDays(afterSkipDate, 7);
      const summary = packageSummaries.get(subscription.id);
      return { currentPackage: purchased, packageSummary: summary ? { purchased: summary.purchased, realized: summary.realized, remaining: summary.remaining, openForAdditions: summary.open, paymentStatus: summary.paymentStatus } : null, maxPauseUntil: maximumPauseDate(String(subscription.pause_started_on ?? localDateAt())), id: subscription.id, version: subscription.version, status: subscription.status, paymentMethod: subscription.payment_method, pauseUntil: subscription.pause_until, renewalEnabled: subscription.renewal_enabled !== 0, nextDeliveryDate: subscription.next_delivery_date, cutoffAt, locked: Boolean(window?.locked_at) || Date.now() >= Date.parse(cutoffAt), afterSkipDate, cancellationReason: subscription.cancellation_reason, items: items.filter((item) => item.subscription_id === subscription.id).map((item) => ({ id: item.id, productId: item.product_id, productName: item.product_name, unitLabel: item.unit_label, priceMinor: item.price_minor, quantity: item.quantity, cadence: item.cadence, cadenceAnchorDate: item.cadence_anchor_date, dueNext: isCadenceDue(item.cadence_anchor_date, subscription.next_delivery_date, item.cadence), status: item.status })), nextOnlyAddons: addons.filter((item) => item.subscription_id === subscription.id) };
    }),
    currentDate: localDateAt(),
    packages: purchasedLines,
    deliveryHistory: [...deliveryHistory.map((delivery) => ({ ...delivery, items: historyItems.filter((item) => item.delivery_order_id === delivery.id) })), ...skips.map((skip) => ({ ...skip, status: "skipped", items: [] }))].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50),
    addonProducts,
    oneTimeDeliveries: [...new Set(oneTimeItems.map((item) => item.delivery_date))].map((date) => ({ date, items: oneTimeItems.filter((item) => item.delivery_date === date) })),
    orders,
    credits,
    // Cities the account address form offers: built-in plus those added in the admin.
    deliveryCities: deliveryCityNames(settings),
  };
}

async function assertSubscriptionMutable(subscription: SubscriptionRow): Promise<void> {
  await assertDeliveryEditable(subscription.next_delivery_date);
}

/**
 * Resume whose pause the deadline lock already ended (the due delivery stays on its locked route and the
 * subscription moved on to its next date). The lock made the state change; this records the customer's
 * request once — idempotency record, audit and notification — without a second version bump.
 */
async function recordResumeEndedAtDeadline(customerId: string, before: SubscriptionRow, current: SubscriptionRow, input: Record<string, unknown>, mutationKey: string, requestHash: string, actor: "customer" | "admin") {
  const subscriptionId = before.id;
  const expectedVersion = before.version;
  const settings = await getBusinessSettings();
  const nextDelivery = await first<{ cutoff_at: string } & Record<string, unknown>>("SELECT cutoff_at FROM deliveries WHERE delivery_date = ?", current.next_delivery_date);
  const cutoffAt = nextDelivery?.cutoff_at ?? cutoffForDelivery(current.next_delivery_date, settings.cutoffHours, settings.deliveryLocalTime);
  const response = { subscriptionId, action: "resume", appliesTo: "current", cancelAfterPackage: false, version: current.version, adjustmentMinor: 0, currency: "RSD", addonOrder: null, surcharge: null };
  const guard = mutationGuard("EXISTS (SELECT 1 FROM subscriptions WHERE id = ? AND customer_id = ? AND version = ? AND status = 'active')", [subscriptionId, customerId, current.version]);
  try {
    await batch([
      guard.check,
      { sql: "INSERT INTO subscription_mutation_versions (id, subscription_id, expected_version, mutation_key) VALUES (?, ?, ?, ?)", bindings: [crypto.randomUUID(), subscriptionId, expectedVersion, mutationKey] },
      { sql: "INSERT INTO idempotency_keys (id, namespace, key, request_hash, response_json, status_code, expires_at) VALUES (?, 'subscription-mutation', ?, ?, ?, 200, ?)", bindings: [crypto.randomUUID(), mutationKey, requestHash, JSON.stringify(response), new Date(Date.now() + 400 * 86_400_000).toISOString()] },
      audit(actor, actor === "admin" ? "admin-panel" : customerId, "subscription.resume", "subscription", subscriptionId, before, { ...input, adjustmentMinor: 0, endedAtDeadline: before.next_delivery_date }),
      enqueue("subscription.resume", "subscription", subscriptionId, { customerId, nextDeliveryDate: current.next_delivery_date, cancelAfterPackage: false, appliesTo: "current", previousDeliveryDate: before.next_delivery_date, cutoffAt, adjustmentMinor: 0, addonOrder: null, surcharge: null }),
      { sql: "UPDATE deliveries SET generation_key = ? || ':' || id WHERE status = 'open' AND delivery_date >= ?", bindings: [`changed:${crypto.randomUUID()}`, localDateAt()] },
      guard.cleanup,
    ]);
  } catch (error) {
    const raced = await first<{ request_hash: string; response_json: string | null } & Record<string, unknown>>("SELECT request_hash, response_json FROM idempotency_keys WHERE namespace = 'subscription-mutation' AND key = ?", mutationKey);
    if (raced?.request_hash === requestHash && raced.response_json) return { ...JSON.parse(raced.response_json), account: await getAccount(customerId) };
    const latest = await first<{ version: number } & Record<string, unknown>>("SELECT version FROM subscriptions WHERE id = ? AND customer_id = ?", subscriptionId, customerId);
    if (latest) throw new DomainError("SUBSCRIPTION_VERSION_CONFLICT", "Pretplata je promenjena u drugom prozoru. Učitani su najnoviji podaci.", 409, { expectedVersion, currentVersion: latest.version });
    throw error;
  }
  const openDeliveries = await all<{ delivery_date: string } & Record<string, unknown>>("SELECT delivery_date FROM deliveries WHERE status = 'open' AND delivery_date >= ?", localDateAt());
  for (const { delivery_date: date } of openDeliveries) await generateDelivery(date, `account-refresh:${subscriptionId}:${date}:${mutationKey}`);
  return { ...response, account: await getAccount(customerId) };
}

async function paidThisMonth(subscriptionId: string, date: string): Promise<boolean> {
  return Boolean(await first<Record<string, unknown>>("SELECT id FROM orders WHERE subscription_id = ? AND kind = 'subscription_invoice' AND payment_status = 'paid' AND substr(delivery_date, 1, 7) = ? LIMIT 1", subscriptionId, date.slice(0, 7)));
}

export async function mutateSubscription(customerId: string, subscriptionId: string, input: Record<string, unknown>, rawKey: string | null, actor: "customer" | "admin" = "customer") {
  const mutationKey = requiredString(rawKey ?? input.idempotencyKey, "Idempotency-Key", 200);
  assertDomain(mutationKey.length >= 8, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key must contain at least 8 characters.", 422);
  const requestHash = await stableJsonHash({ customerId, subscriptionId, input });
  const replay = await first<{ request_hash: string; response_json: string | null } & Record<string, unknown>>("SELECT request_hash, response_json FROM idempotency_keys WHERE namespace = 'subscription-mutation' AND key = ?", mutationKey);
  if (replay) {
    assertDomain(replay.request_hash === requestHash, "IDEMPOTENCY_CONFLICT", "Ovaj Idempotency-Key je već iskorišćen za drugu izmenu.", 409);
    const saved = replay.response_json ? JSON.parse(replay.response_json) as Record<string, unknown> : { subscriptionId, status: "processing" };
    return { ...saved, account: await getAccount(customerId) };
  }
  const subscription = await first<SubscriptionRow>("SELECT * FROM subscriptions WHERE id = ? AND customer_id = ?", subscriptionId, customerId);
  if (!subscription) throw new DomainError("SUBSCRIPTION_NOT_FOUND", "Subscription was not found.", 404);
  const expectedVersion = positiveInt(input.expectedVersion, "expectedVersion", 1_000_000_000);
  assertDomain(expectedVersion === subscription.version, "SUBSCRIPTION_VERSION_CONFLICT", "Pretplata je promenjena u drugom prozoru. Učitani su najnoviji podaci.", 409, { expectedVersion, currentVersion: subscription.version });
  const action = enumValue(input.action, "action", ["add_item", "update_item", "remove_item", "add_next_only", "add_quantity", "skip_next", "slow_down", "pause", "resume", "cancel"] as const);
  assertDomain(subscription.status !== "cancelled", "SUBSCRIPTION_CANCELLED", "A cancelled subscription is terminal and cannot be changed or resumed.", 409);
  if (action === "resume") assertDomain(subscription.status === "paused", "INVALID_SUBSCRIPTION_STATE", "Only a paused subscription can be resumed.", 409);
  if (["add_item", "update_item", "remove_item", "add_next_only", "add_quantity", "skip_next", "slow_down"].includes(action)) {
    assertDomain(subscription.status === "active", "INVALID_SUBSCRIPTION_STATE", "This action requires an active subscription.", 409);
  }
  // Resume intentionally schedules a new future delivery and never edits a stale/locked snapshot.
  if (action !== "resume") await assertSubscriptionMutable(subscription);
  else {
    // The deadline of the current next delivery has passed but the route is not locked yet (page loaded
    // before the cutoff, daily job not run). Lock it first, exactly as the deadline would: a pause that
    // already ends on that delivery keeps it on the route and the lock itself turns the subscription active.
    const deadline = await deliveryDeadline(subscription.next_delivery_date);
    if (deadline.locked) {
      await generateDelivery(deadline.date, `deadline:${deadline.date}`);
      const current = await first<SubscriptionRow>("SELECT * FROM subscriptions WHERE id = ? AND customer_id = ?", subscriptionId, customerId);
      if (current && current.version !== expectedVersion) {
        assertDomain(current.status === "active" && current.version === expectedVersion + 1, "SUBSCRIPTION_VERSION_CONFLICT", "Pretplata je promenjena u drugom prozoru. Učitani su najnoviji podaci.", 409, { expectedVersion, currentVersion: current.version });
        return recordResumeEndedAtDeadline(customerId, subscription, current, input, mutationKey, requestHash, actor);
      }
    }
  }
  const now = new Date().toISOString();
  const statements: Array<{ sql: string; bindings?: SqlValue[] }> = [
    { sql: "INSERT INTO subscription_mutation_versions (id, subscription_id, expected_version, mutation_key) VALUES (?, ?, ?, ?)", bindings: [crypto.randomUUID(), subscriptionId, expectedVersion, mutationKey] },
    { sql: "UPDATE subscriptions SET version = version + 1, updated_at = ? WHERE id = ? AND customer_id = ? AND version = ?", bindings: [now, subscriptionId, customerId, expectedVersion] },
  ];
  let resultingNextDeliveryDate = subscription.next_delivery_date;
  let adjustmentMinor = 0;
  let addonOrder: Record<string, unknown> | null = null;
  const activeItems = await all<SubscriptionItemRow & { price_minor: number }>("SELECT si.*, COALESCE(p.subscription_price_minor, p.price_minor) AS price_minor FROM subscription_items si JOIN products p ON p.id = si.product_id WHERE si.subscription_id = ? AND si.status = 'active'", subscriptionId);
  const pendingAddons = await all<{ id: string; order_id: string | null; payment_status: string | null; total_minor: number | null } & Record<string, unknown>>("SELECT nda.id, nda.order_id, o.payment_status, o.total_minor FROM next_delivery_addons nda LEFT JOIN orders o ON o.id = nda.order_id WHERE nda.subscription_id = ? AND nda.consumed_at IS NULL AND nda.cancelled_at IS NULL", subscriptionId);
  const purchasedPackage = await openPackage(subscriptionId);
  const paid = !purchasedPackage && await paidThisMonth(subscriptionId, subscription.next_delivery_date);
  const schedule = purchasedPackage ? await packageSchedule(subscriptionId) : activeItems;
  const deliveryValue = activeItems.filter((item) => isCadenceDue(item.cadence_anchor_date, subscription.next_delivery_date, item.cadence)).reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
  const dueCount = (item: Pick<SubscriptionItemRow, "cadence_anchor_date" | "cadence">, cadence = item.cadence) => {
    let count = 0;
    const month = subscription.next_delivery_date.slice(0, 7);
    for (let date = subscription.next_delivery_date; date.startsWith(month); date = addLocalDays(date, 7)) {
      if (isCadenceDue(item.cadence_anchor_date, date, cadence)) count += 1;
    }
    return count;
  };

  let surcharge: Record<string, unknown> | null = null;
  if (action === "add_item" || action === "update_item" || action === "add_next_only" || action === "add_quantity") {
    // A paid package can only grow: litres/products are added one-time (next delivery) or regularly
    // (every remaining delivery of the package and onward). Each addition is its own surcharge order.
    let productId: string;
    let quantity: number;
    let scope: SurchargeScope;
    let item: (SubscriptionItemRow & { price_minor: number }) | undefined;
    if (action === "update_item") {
      const itemId = requiredString(input.itemId, "itemId", 100);
      item = activeItems.find((candidate) => candidate.id === itemId);
      assertDomain(item, "SUBSCRIPTION_ITEM_NOT_FOUND", "Subscription item was not found.", 404);
      if (input.cadence !== undefined && input.cadence !== item.cadence) weeklyCadence(input.cadence);
      const requested = input.quantity === undefined ? item.quantity : positiveInt(input.quantity, "quantity", 100);
      assertDomain(requested >= item.quantity, "QUANTITY_DECREASE_NOT_ALLOWED", QUANTITY_DECREASE_MESSAGE, 422, { currentQuantity: item.quantity, requestedQuantity: requested });
      productId = item.product_id;
      quantity = requested - item.quantity;
      scope = input.scope === undefined ? "regular" : enumValue(input.scope, "scope", ["next_only", "regular"] as const);
      if (quantity === 0) {
        assertDomain(input.cadence === "weekly" && item.cadence !== "weekly", "NO_CHANGE", "Nema izmene za čuvanje.", 422);
        statements.push({ sql: "UPDATE subscription_items SET cadence = 'weekly', updated_at = ? WHERE id = ?", bindings: [now, item.id] });
      }
    } else {
      productId = requiredString(input.productId, "productId", 100);
      quantity = positiveInt(input.quantity, "quantity", 100);
      scope = action === "add_next_only" ? "next_only" : action === "add_item" ? "regular" : enumValue(input.scope, "scope", ["next_only", "regular"] as const);
      if (action === "add_item" || input.cadence !== undefined) weeklyCadence(input.cadence ?? "weekly");
    }
    if (quantity > 0) {
      const product = await first<ProductRow>("SELECT * FROM products WHERE id = ? AND is_active = 1", productId);
      assertDomain(product, "PRODUCT_UNAVAILABLE", "Proizvod trenutno nije dostupan.", 409);
      if (scope === "regular") assertDomain(product.allow_subscription, "SUBSCRIPTION_UNAVAILABLE", "Proizvod nije dostupan za redovnu dostavu.", 409);
      const existingItem = item ?? activeItems.find((candidate) => candidate.product_id === productId && candidate.cadence === "weekly");
      const quote = await quoteSurcharge(subscriptionId, product, quantity, scope, existingItem?.quantity ?? 0);
      if (input.expectedAmountMinor !== undefined) assertDomain(input.expectedAmountMinor === quote.amountMinor, "SURCHARGE_CHANGED", "Iznos doplate se promenio. Proveri novi iznos pre potvrde.", 409, { quote });
      if (scope === "regular") {
        if (existingItem) {
          assertDomain(existingItem.quantity + quantity <= 100, "VALIDATION_ERROR", "Najviše 100 komada po stavci.", 422);
          statements.push({ sql: "UPDATE subscription_items SET quantity = quantity + ?, cadence = CASE WHEN ? = 'weekly' THEN 'weekly' ELSE cadence END, updated_at = ? WHERE id = ?", bindings: [quantity, String(input.cadence ?? existingItem.cadence), now, existingItem.id] });
        } else {
          const anchor = schedule.find((line) => line.cadence === "weekly")?.cadence_anchor_date ?? subscription.next_delivery_date;
          statements.push({ sql: "INSERT INTO subscription_items (id, subscription_id, product_id, quantity, cadence, cadence_anchor_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'weekly', ?, 'active', ?, ?)", bindings: [crypto.randomUUID(), subscriptionId, productId, quantity, anchor, now, now] });
        }
      }
      if (quote.deliveries > 0) {
        const surchargeHash = await stableJsonHash({ namespace: "package-surcharge", mutationKey });
        const surchargeOrderId = `ord_${surchargeHash.slice(0, 32)}`;
        const surchargeId = `psc_${surchargeHash.slice(0, 32)}`;
        const orderItemId = crypto.randomUUID();
        const surchargeOrderKey = `surcharge:${mutationKey}`;
        const totalMinor = quote.amountMinor;
        const units = quantity * quote.deliveries;
        assertDomain(subscription.payment_method !== "card" || subscription.payment_provider_ref, "PAYMENT_METHOD_REQUIRED", "Sačuvani način kartičnog plaćanja nije dostupan; izaberite gotovinu ili ažurirajte karticu.", 409);
        const payment = totalMinor === 0 ? { status: "paid" as const, providerReference: "zero_amount" } : await localPaymentGateway.authorize({ idempotencyKey: surchargeOrderKey, orderId: surchargeOrderId, amountMinor: totalMinor, currency: "RSD", method: subscription.payment_method, paymentToken: subscription.payment_provider_ref ?? undefined });
        assertDomain(payment.status !== "failed", "PAYMENT_FAILED", "Naplata doplate nije uspela.", 402);
        const surchargeOrderNumber = orderNumber(surchargeHash);
        const note = scope === "regular" ? `Doplata: +${quantity} × ${product.name} u ${quote.deliveries} preostale dostave paketa` : `Doplata uz dostavu ${subscription.next_delivery_date}`;
        statements.push({ sql: "INSERT INTO orders (id, order_number, customer_id, subscription_id, kind, payment_method, payment_provider_ref, payment_status, fulfillment_status, delivery_date, subtotal_minor, discount_minor, delivery_fee_minor, payment_fee_minor, estimated_delivery_cost_minor, credit_applied_minor, total_minor, currency, customer_note, source_json, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, 'planned', ?, ?, 0, 0, 0, 0, 0, ?, 'RSD', ?, ?, ?, ?, ?)", bindings: [surchargeOrderId, surchargeOrderNumber, customerId, subscriptionId, subscription.payment_method, payment.providerReference, payment.status, subscription.next_delivery_date, totalMinor, totalMinor, note, JSON.stringify({ type: "package_surcharge", scope, subscriptionId, surchargeId, ...(scope === "next_only" ? { legacyType: "next_delivery_addon" } : {}) }), surchargeOrderKey, now, now] });
        statements.push({ sql: "INSERT INTO order_items (id, order_id, product_id, product_name, unit_label, quantity, unit_price_minor, unit_cost_minor, unit_packaging_cost_minor, total_cost_minor, line_total_minor, purchase_type, cadence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", bindings: [orderItemId, surchargeOrderId, product.id, product.name, product.unit_label, units, quote.unitPriceMinor, product.cost_minor, product.packaging_cost_minor, (product.cost_minor + product.packaging_cost_minor) * units, totalMinor, scope === "regular" ? "subscription" : "one_time", scope === "regular" ? "weekly" : null] });
        statements.push({ sql: "UPDATE order_items SET fiscal_tax_label = (SELECT fiscal_tax_label FROM products WHERE products.id = order_items.product_id) WHERE id = ?", bindings: [orderItemId] });
        statements.push({ sql: "UPDATE orders SET shipping_json=(SELECT shipping_json FROM subscriptions WHERE id=?),billing_json=(SELECT billing_json FROM subscriptions WHERE id=?) WHERE id=?", bindings: [subscriptionId, subscriptionId, surchargeOrderId] });
        statements.push({ sql: "INSERT INTO package_surcharges (id, customer_id, subscription_id, package_id, order_id, order_item_id, product_id, scope, quantity_per_delivery, deliveries, interval_days, unit_price_minor, amount_minor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", bindings: [surchargeId, customerId, subscriptionId, quote.packageId, surchargeOrderId, orderItemId, product.id, scope, quantity, quote.deliveries, quote.intervalDays, quote.unitPriceMinor, totalMinor] });
        const lastDate = addLocalDays(subscription.next_delivery_date, quote.intervalDays * Math.max(0, quote.deliveries - 1));
        statements.push(...await reserveInventory(surchargeOrderId, [{ productId, quantity: units, lastDate }]));
        if (scope === "next_only") statements.push({ sql: "INSERT INTO next_delivery_addons (id, subscription_id, product_id, delivery_date, quantity, unit_price_minor, order_id) VALUES (?, ?, ?, ?, ?, ?, ?)", bindings: [crypto.randomUUID(), subscriptionId, productId, subscription.next_delivery_date, quantity, quote.unitPriceMinor, surchargeOrderId] });
        addonOrder = { id: surchargeOrderId, orderNumber: surchargeOrderNumber, totalMinor, paymentStatus: payment.status, paymentMethod: subscription.payment_method, deliveryDate: subscription.next_delivery_date };
        surcharge = { id: surchargeId, orderId: surchargeOrderId, orderNumber: surchargeOrderNumber, scope, productId, productName: product.name, currentQuantity: quote.currentQuantity, addedQuantity: quantity, newQuantity: quote.newQuantity, unitPriceMinor: quote.unitPriceMinor, perDeliveryMinor: quote.perDeliveryMinor, deliveries: quote.deliveries, amountMinor: totalMinor, paymentStatus: payment.status, paymentMethod: subscription.payment_method };
        statements.push(audit(actor, actor === "admin" ? "admin-panel" : customerId, "package.surcharge_created", "order", surchargeOrderId, null, surcharge));
        statements.push(enqueue("order.created", "order", surchargeOrderId, { order: addonOrder, source: "package_surcharge" }));
        statements.push(enqueue("email.order_confirmation.requested", "order", surchargeOrderId, { order: addonOrder, source: "package_surcharge" }));
        statements.push(enqueue(payment.status === "paid" ? "payment.captured" : "payment.cash_due", "order", surchargeOrderId, addonOrder));
        if (payment.status === "paid" && totalMinor > 0) {
          statements.push(enqueue("fiscal.receipt.requested", "order", surchargeOrderId, addonOrder));
          statements.push(purchaseAnalyticsEvent(surchargeOrderId, surchargeOrderNumber, "package-surcharge"));
        }
      } else {
        surcharge = { scope, productId, productName: product.name, currentQuantity: quote.currentQuantity, addedQuantity: quantity, newQuantity: quote.newQuantity, unitPriceMinor: quote.unitPriceMinor, perDeliveryMinor: quote.perDeliveryMinor, deliveries: 0, amountMinor: 0 };
      }
    }
  } else if (action === "remove_item") {
    throw new DomainError("QUANTITY_DECREASE_NOT_ALLOWED", QUANTITY_DECREASE_MESSAGE, 422);
  } else if (action === "slow_down") {
    weeklyCadence("biweekly");
  } else if (action === "skip_next") {
    // Like resume, land on the next date the customer can still change: due by cadence,
    // not a holiday, and not a route that is already locked or past its cutoff.
    const skipSettings = await getBusinessSettings();
    let nextDueDate = addLocalDays(subscription.next_delivery_date, 7);
    for (let attempts = 0; attempts < 12; attempts += 1) {
      const due = !activeItems.length || schedule.some((item) => isCadenceDue(item.cadence_anchor_date, nextDueDate, item.cadence));
      const route = await first<{ cutoff_at: string; locked_at: string | null } & Record<string, unknown>>("SELECT cutoff_at, locked_at FROM deliveries WHERE delivery_date = ?", nextDueDate);
      const cutoffAt = route?.cutoff_at ?? cutoffForDelivery(nextDueDate, skipSettings.cutoffHours, skipSettings.deliveryLocalTime);
      if (due && !skipSettings.holidays.includes(nextDueDate) && !route?.locked_at && Date.now() < Date.parse(cutoffAt)) break;
      nextDueDate = addLocalDays(nextDueDate, 7);
    }
    statements.push({ sql: "INSERT INTO subscription_skips (id, subscription_id, delivery_date) VALUES (?, ?, ?) ON CONFLICT(subscription_id, delivery_date) DO NOTHING", bindings: [crypto.randomUUID(), subscriptionId, subscription.next_delivery_date] });
    statements.push({ sql: "UPDATE subscriptions SET next_delivery_date = ?, updated_at = ? WHERE id = ?", bindings: [nextDueDate, now, subscriptionId] });
    resultingNextDeliveryDate = nextDueDate;
    if (paid) adjustmentMinor = deliveryValue;
  } else if (action === "pause") {
    const pauseUntil = assertLocalDate(input.pauseUntil, "pauseUntil");
    assertDomain(pauseUntil <= maximumPauseDate(String(subscription.pause_started_on ?? localDateAt())), "PAUSE_TOO_LONG", "Pauza može trajati najviše tri kalendarska meseca od danas.", 422);
    assertDomain(pauseUntil > subscription.next_delivery_date, "VALIDATION_ERROR", "pauseUntil must be after the next delivery.", 422);
    let resumeDate = subscription.next_delivery_date;
    while (resumeDate < pauseUntil) resumeDate = addLocalDays(resumeDate, 7);
    for (let attempts = 0; attempts < 8 && activeItems.length && !schedule.some((item) => isCadenceDue(item.cadence_anchor_date, resumeDate, item.cadence)); attempts += 1) resumeDate = addLocalDays(resumeDate, 7);
    resultingNextDeliveryDate = resumeDate;
    statements.push({ sql: "UPDATE subscriptions SET status = 'paused', pause_started_on = COALESCE(pause_started_on, ?), pause_until = ?, next_delivery_date = ?, updated_at = ? WHERE id = ?", bindings: [localDateAt(), pauseUntil, resumeDate, now, subscriptionId] });
    if (paid) {
      for (let date = subscription.next_delivery_date; date < resumeDate && date.startsWith(subscription.next_delivery_date.slice(0, 7)); date = addLocalDays(date, 7)) {
        adjustmentMinor += activeItems.filter((item) => isCadenceDue(item.cadence_anchor_date, date, item.cadence)).reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
      }
    }
  } else if (action === "resume") {
    const settings = await getBusinessSettings();
    let resumeDate = nextWeekday(new Date(), new Date(`${activeItems[0]?.cadence_anchor_date ?? subscription.next_delivery_date}T12:00:00Z`).getUTCDay());
    for (let attempts = 0; attempts < 12; attempts += 1) {
      const delivery = await first<{ cutoff_at: string; locked_at: string | null } & Record<string, unknown>>("SELECT cutoff_at, locked_at FROM deliveries WHERE delivery_date = ?", resumeDate);
      const cutoffAt = delivery?.cutoff_at ?? cutoffForDelivery(resumeDate, settings.cutoffHours, settings.deliveryLocalTime);
      if (!settings.holidays.includes(resumeDate) && !delivery?.locked_at && !(await first("SELECT id FROM subscription_skips WHERE subscription_id = ? AND delivery_date = ?", subscriptionId, resumeDate)) && Date.now() < Date.parse(cutoffAt) && schedule.some((item) => isCadenceDue(item.cadence_anchor_date, resumeDate, item.cadence))) break;
      resumeDate = addLocalDays(resumeDate, 7);
    }
    resultingNextDeliveryDate = resumeDate;
    statements.push({ sql: "UPDATE subscriptions SET status = 'active', pause_until = NULL, pause_started_on = NULL, next_delivery_date = ?, updated_at = ? WHERE id = ?", bindings: [resumeDate, now, subscriptionId] });
  } else if (action === "cancel" && purchasedPackage && purchasedPackage.payment_status === "paid") {
    statements.push({ sql: "UPDATE subscriptions SET renewal_enabled = 0, cancellation_reason = ?, updated_at = ? WHERE id = ?", bindings: [optionalString(input.reason, "reason", 240) ?? "cancel_after_package", now, subscriptionId] });
  } else if (action === "cancel") {
    const reason = optionalString(input.reason, "reason", 240) ?? "not_provided";
    statements.push({ sql: "UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?", bindings: [now, reason, now, subscriptionId] });
    if (paid) adjustmentMinor = activeItems.reduce((sum, item) => sum + item.price_minor * item.quantity * dueCount(item), 0);
    if (purchasedPackage) {
      statements.push({ sql: "UPDATE subscription_packages SET status = 'completed', completed_at = ? WHERE id = ?", bindings: [now, String(purchasedPackage.id)] });
      statements.push({ sql: "UPDATE orders SET fulfillment_status = 'cancelled', updated_at = ? WHERE id = ?", bindings: [now, String(purchasedPackage.order_id)] });
    }
    const paidAddonCredit = pendingAddons.filter((addon) => addon.payment_status === "paid").reduce((sum, addon) => sum + Number(addon.total_minor ?? 0), 0);
    adjustmentMinor += paidAddonCredit;
    statements.push({ sql: "UPDATE next_delivery_addons SET cancelled_at = ? WHERE subscription_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL", bindings: [now, subscriptionId] });
    // Unpaid package cancelled: its regular surcharges are cancelled with it (paid ones are credited).
    adjustmentMinor += Number((await first<Record<string, unknown>>("SELECT COALESCE(SUM(o.total_minor), 0) AS total FROM package_surcharges ps JOIN orders o ON o.id = ps.order_id WHERE ps.subscription_id = ? AND ps.scope = 'regular' AND ps.status = 'active' AND o.payment_status = 'paid'", subscriptionId))?.total ?? 0);
    statements.push({ sql: "UPDATE orders SET fulfillment_status = 'cancelled', updated_at = ? WHERE id IN (SELECT order_id FROM package_surcharges WHERE subscription_id = ? AND scope = 'regular' AND status = 'active')", bindings: [now, subscriptionId] });
    statements.push({ sql: "UPDATE package_surcharges SET status = 'cancelled' WHERE subscription_id = ? AND status = 'active'", bindings: [subscriptionId] });
    statements.push({ sql: "UPDATE orders SET fulfillment_status = 'cancelled', updated_at = ? WHERE id IN (SELECT order_id FROM next_delivery_addons WHERE subscription_id = ? AND cancelled_at = ? AND order_id IS NOT NULL)", bindings: [now, subscriptionId, now] });
  }
  if (resultingNextDeliveryDate !== subscription.next_delivery_date && action !== "cancel") {
    statements.push({ sql: "UPDATE next_delivery_addons SET delivery_date = ? WHERE subscription_id = ? AND delivery_date = ? AND consumed_at IS NULL AND cancelled_at IS NULL", bindings: [resultingNextDeliveryDate, subscriptionId, subscription.next_delivery_date] });
    statements.push({ sql: "UPDATE orders SET delivery_date = ?, updated_at = ? WHERE id IN (SELECT order_id FROM next_delivery_addons WHERE subscription_id = ? AND delivery_date = ? AND consumed_at IS NULL AND cancelled_at IS NULL AND order_id IS NOT NULL)", bindings: [resultingNextDeliveryDate, now, subscriptionId, resultingNextDeliveryDate] });
  }
  if (adjustmentMinor !== 0) statements.push({ sql: "INSERT INTO credits_ledger (id, customer_id, subscription_id, amount_minor, reason, status) VALUES (?, ?, ?, ?, ?, 'open')", bindings: [crypto.randomUUID(), customerId, subscriptionId, adjustmentMinor, `paid_month_${action}`] });
  const response = { subscriptionId, action, appliesTo: surcharge ? (surcharge.scope === "regular" ? "package_and_onward" : "next_delivery") : "current", cancelAfterPackage: action === "cancel" && purchasedPackage?.payment_status === "paid", version: expectedVersion + 1, adjustmentMinor, currency: "RSD", addonOrder, surcharge };
  statements.push({ sql: "INSERT INTO idempotency_keys (id, namespace, key, request_hash, response_json, status_code, expires_at) VALUES (?, 'subscription-mutation', ?, ?, ?, 200, ?)", bindings: [crypto.randomUUID(), mutationKey, requestHash, JSON.stringify(response), new Date(Date.now() + 400 * 86_400_000).toISOString()] });
  statements.push(audit(actor, actor === "admin" ? "admin-panel" : customerId, `subscription.${action}`, "subscription", subscriptionId, subscription, { ...input, adjustmentMinor }));
  const notificationSettings = await getBusinessSettings();
  const notificationDelivery = action === "cancel" ? null : await first<{ cutoff_at: string } & Record<string, unknown>>("SELECT cutoff_at FROM deliveries WHERE delivery_date = ?", resultingNextDeliveryDate);
  const notificationCutoffAt = action === "cancel" ? null : notificationDelivery?.cutoff_at ?? cutoffForDelivery(resultingNextDeliveryDate, notificationSettings.cutoffHours, notificationSettings.deliveryLocalTime);
  statements.push(enqueue(`subscription.${action}`, "subscription", subscriptionId, { customerId, nextDeliveryDate: action === "cancel" && !response.cancelAfterPackage ? null : resultingNextDeliveryDate, cancelAfterPackage: response.cancelAfterPackage, appliesTo: response.appliesTo, previousDeliveryDate: subscription.next_delivery_date, pauseUntil: input.pauseUntil, quantity: surcharge ? surcharge.newQuantity : input.quantity, cadence: input.cadence, cutoffAt: notificationCutoffAt, adjustmentMinor, addonOrder, surcharge }));
  if (action !== "resume") await assertSubscriptionMutable(subscription);
  statements.push({ sql: "UPDATE deliveries SET generation_key = ? || ':' || id WHERE status = 'open' AND delivery_date >= ?", bindings: [`changed:${crypto.randomUUID()}`, localDateAt()] });
  const guard = mutationGuard("EXISTS (SELECT 1 FROM subscriptions WHERE id = ? AND customer_id = ? AND version = ?)", [subscriptionId, customerId, expectedVersion]);
  try {
    await batch([guard.check, ...statements, guard.cleanup]);
  } catch (error) {
    const raced = await first<{ request_hash: string; response_json: string | null } & Record<string, unknown>>("SELECT request_hash, response_json FROM idempotency_keys WHERE namespace = 'subscription-mutation' AND key = ?", mutationKey);
    if (raced?.request_hash === requestHash && raced.response_json) return { ...JSON.parse(raced.response_json), account: await getAccount(customerId) };
    const current = await first<{ version: number } & Record<string, unknown>>("SELECT version FROM subscriptions WHERE id = ? AND customer_id = ?", subscriptionId, customerId);
    if (current && current.version !== expectedVersion) throw new DomainError("SUBSCRIPTION_VERSION_CONFLICT", "Pretplata je promenjena u drugom prozoru. Učitani su najnoviji podaci.", 409, { expectedVersion, currentVersion: current.version });
    throw error;
  }
  // Open projections are operational read models, so refresh them immediately after an accepted pre-cutoff mutation.
  // Locked snapshots are never regenerated. A distinct key makes each accepted mutation a new idempotent generation run.
  const openDeliveries = await all<{ delivery_date: string } & Record<string, unknown>>("SELECT delivery_date FROM deliveries WHERE status = 'open' AND delivery_date >= ?", localDateAt());
  for (const { delivery_date: date } of openDeliveries) await generateDelivery(date, `account-refresh:${subscriptionId}:${date}:${mutationKey}`);
  return { ...response, account: await getAccount(customerId) };
}
