import { expect, test } from "@playwright/test";
import { formatDate } from "../../app/lib/frontend";
import { cyr } from "./cyr";
import { acceptNecessary, addDaysIso, addMilkFromShop, freshIp, noHorizontalScroll, weekdayOf } from "./tp-helpers";

// Client request, 28 Dec 2026: "Napuni frižider" opens the cart at once, and the delivery
// city is asked first because Novi Sad gets milk only on Fridays.
test("city picked in the shop drives the dates in the drawer, the cart and checkout", async ({ page, context }) => {
  test.setTimeout(90_000);
  await freshIp(context);
  const card = await addMilkFromShop(page, { type: "one_time", litres: 2 });
  const hint = cyr("Izaberi grad da vidiš datum dostave.");
  await expect(card).toContainText(hint);
  await page.locator(".store-page .delivery-city").getByRole("button", { name: cyr("Novi Sad") }).click();
  await expect(card).not.toContainText(hint);
  await noHorizontalScroll(page, "shop with city");

  await card.locator(".configurator-actions button").click();
  const drawer = page.locator(".cart-drawer");
  await expect(drawer).toHaveAttribute("data-open", "true");
  await expect(drawer.getByRole("button", { name: cyr("Novi Sad") })).toHaveAttribute("aria-pressed", "true");
  // Every open date of the next month, from the calendar that a tap on the city opens.
  const month = drawer.getByRole("region", { name: cyr("Kalendar dostave") });
  const today = new Date().toISOString().slice(0, 10);
  const byLabel = new Map(Array.from({ length: 70 }, (_, i) => addDaysIso(today, i - 1)).map((date) => [formatDate(date, "sr-cyrl"), date]));
  const values = async () => (await month.locator("button:not(:disabled)").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!))).map((label) => byLabel.get(label)!);
  await expect(month).toHaveCount(0);
  await drawer.getByRole("button", { name: cyr("Novi Sad") }).click();
  const fridays = await values();
  expect(fridays.length).toBeGreaterThan(1);
  expect(fridays.every((date) => weekdayOf(date) === 5 && date <= addDaysIso(today, 32))).toBe(true);
  await expect(drawer.locator(".cart-drawer-foot")).toContainText(formatDate(fridays[0], "sr-cyrl"));

  await drawer.getByRole("button", { name: cyr("Beograd") }).click();
  await expect.poll(async () => (await values()).some((date) => weekdayOf(date) === 2)).toBe(true);
  await drawer.getByRole("button", { name: cyr("Novi Sad") }).click();
  await month.getByRole("button", { name: formatDate(fridays[1], "sr-cyrl") }).click();
  await expect(month).toHaveCount(0);
  const picked = formatDate(fridays[1], "sr-cyrl");
  await expect(drawer.locator(".cart-drawer-foot")).toContainText(picked);
  await page.screenshot({ path: `test-results/city-drawer-${page.viewportSize()!.width}.png` });

  // The choice survives a reload and reaches the cart page and checkout.
  await page.goto("/korpa");
  await expect(page.locator(".delivery-summary")).toContainText(picked);
  await noHorizontalScroll(page, "cart with city");
  await page.goto("/checkout");
  await expect(page.getByLabel(cyr("Grad"), { exact: true })).toHaveValue("Novi Sad");
  await page.getByLabel(cyr("Poštanski broj"), { exact: true }).fill("21000");
  await expect(page.locator(".calendar-trigger")).toContainText(picked);
  await expect(page.getByRole("radio", { name: cyr("Petak"), exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: cyr("Utorak"), exact: true })).toHaveCount(0);
  await expect(page.locator("#delivery-area-status")).toContainText(cyr("Grad i poštanski broj su u zoni dostave."));
});

test("a date picked at checkout stays picked after the typed city is remembered", async ({ page, context }) => {
  await freshIp(context);
  const card = await addMilkFromShop(page, { type: "one_time", litres: 2 });
  await card.locator(".configurator-actions button").click();
  await page.goto("/checkout");
  let loads = 0;
  page.on("request", (request) => { if (request.url().includes("/api/delivery-options")) loads += 1; });
  await page.getByLabel(cyr("Grad"), { exact: true }).fill("Београд");
  await page.getByLabel(cyr("Poštanski broj"), { exact: true }).fill("11000");
  const tuesday = page.getByRole("radio", { name: cyr("Utorak"), exact: true });
  const friday = page.getByRole("radio", { name: cyr("Petak"), exact: true });
  await expect(tuesday).toBeVisible();
  const other = (await tuesday.isChecked()) ? friday : tuesday;
  await other.check();
  await page.waitForTimeout(1500);
  await expect(other).toBeChecked();
  expect(loads).toBe(1);
  await page.locator(".cart-link").click();
  await expect(page.locator(".cart-drawer .delivery-city")).toHaveCount(0);
});

test("without a city the drawer opens but never shows a delivery date", async ({ page, context }) => {
  await freshIp(context);
  await page.goto("/");
  await acceptNecessary(page);
  await page.locator("#izaberite-mleko").scrollIntoViewIfNeeded();
  await page.locator("#izaberite-mleko .configurator-actions button").first().click();
  const drawer = page.locator(".cart-drawer");
  await expect(drawer).toHaveAttribute("data-open", "true");
  await expect(drawer.locator(".cart-drawer-foot")).toContainText(cyr("Izaberi grad da vidiš datum dostave."));
  await expect(drawer.locator(".calendar-toggle")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("data-open", "false");
  // Its parked position can differ by a few pixels; what matters is that it is not shown.
  await expect(drawer).toBeHidden();
  await page.locator("#izaberite-mleko .delivery-city").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/city-home-${page.viewportSize()!.width}.png` });
});
