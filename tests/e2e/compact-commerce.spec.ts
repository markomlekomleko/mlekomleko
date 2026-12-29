import { expect, test } from "@playwright/test";
import { cyr } from "./cyr";

async function acceptNecessary(page: import("@playwright/test").Page) {
  const consent = page.getByRole("button", { name: cyr("Samo neophodno") });
  if (await consent.isVisible()) await consent.click();
}

test("the product page reaches price and purchase controls without a long scroll", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await page.setViewportSize({ width, height: width >= 1000 ? 720 : 844 });
  await page.goto("/proizvodi/sveze-kravlje-mleko-1l");
  await acceptNecessary(page);

  const photograph = page.locator(".product-photos-track img").first();
  const image = await photograph.boundingBox();
  expect(image!.y).toBeGreaterThan(0);
  expect(image!.height).toBeLessThan(page.viewportSize()!.height * 0.75);

  // The price of the chosen purchase type is within one short scroll of the top.
  const price = await page.locator(".configurator button[aria-pressed=\"true\"] strong", { hasText: "RSD" }).first().boundingBox();
  expect(price!.y).toBeLessThan(page.viewportSize()!.height * 1.6);

  const add = page.locator(".configurator-actions button", { hasText: cyr("Napuni frižider") }).first();
  await expect(add).toBeEnabled();
  await add.click();

  await expect(page.locator(".cart-drawer")).toHaveAttribute("data-open", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cart-count")).toHaveText(cyr("2"));
  await expect(page.locator(".cart-link svg")).toBeVisible();
  await page.getByRole("button", { name: cyr("Otvori frižider, 2 jedinice"), exact: true }).click();
  await expect(page.locator(".cart-drawer")).toHaveAttribute("data-open", "true");
  await expect(page.locator(".drawer-item")).toHaveCount(1);
  await expect(page.locator(".cart-drawer-foot .button")).toHaveAttribute("href", "/checkout");

  await page.keyboard.press("Escape");
  await page.goto("/korpa");
  await expect(page.locator(".cart-item:visible")).toHaveCount(1);
  await expect(page.getByRole("link", { name: cyr("Nastavi na podatke za dostavu →") })).toHaveAttribute(
    "href",
    "/checkout",
  );
  const cartTotal = await page.locator(".cart-summary .summary-total > span").last().innerText();
  await page.getByRole("link", { name: cyr("Nastavi na podatke za dostavu →") }).click();
  await expect(page.locator(".checkout-price-preview strong")).toHaveText(cartTotal);
  await expect(page.locator(".checkout-price-preview")).toBeInViewport();
  await expect(page.getByLabel(cyr("Grad"), { exact: true })).toHaveValue("");
  await expect(page.getByLabel(cyr("Poštanski broj"), { exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: cyr("Potvrdi porudžbinu") })).toBeDisabled();
  await expect(page.locator(".cart-summary .delivery-summary")).toHaveCount(0);
  const nameInput = await page.getByLabel(cyr("Ime i prezime")).boundingBox();
  expect(nameInput!.height).toBeLessThanOrEqual(46);
  expect(nameInput!.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByLabel(cyr("Napomena za dostavu (opciono)"))).toBeHidden();
  await page.locator(".checkout-extra-fields summary").click();
  await page.getByLabel(cyr("Napomena za dostavu (opciono)")).fill("Pozovi pre dolaska.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("the shop offers every active product with its own buying controls", async ({ page }) => {
  await page.goto("/prodavnica");
  await acceptNecessary(page);
  // Earlier specs in the same run may leave extra products published, so the expectation is
  // "one buying card per product the storefront currently sells", not a fixed number.
  const { products } = await (await page.request.get("/api/storefront")).json();
  expect(products.length).toBeGreaterThanOrEqual(1);
  const cards = page.locator(".configurator:not(.goat-waitlist)");
  await expect(cards).toHaveCount(products.length);
  // Only cow milk is on sale: the goat milk card is the waiting list, not a product.
  const goatOnSale = products.some((product: { slug: string; name: string }) => /koz|goat/i.test(`${product.slug} ${product.name}`));
  await expect(page.locator(".goat-waitlist")).toHaveCount(goatOnSale ? 0 : 1);
  for (const card of await cards.all()) {
    await expect(card.locator(".purchase-type strong").first()).toBeVisible();
    await expect(card.getByRole("button", { name: cyr("Jednokratna kupovina") })).toBeVisible();
    await expect(card.locator(".configurator-actions button", { hasText: cyr("Napuni frižider") })).toBeEnabled();
    // The photograph must never push the price out of easy reach, whether it sits on
    // top of the card or in the portrait column beside the controls.
    const photo = (await card.locator(".product-photos, .configurator-media").first().boundingBox())!;
    const price = (await card.locator(".purchase-types").boundingBox())!;
    expect(price.y - photo.y).toBeLessThanOrEqual(page.viewportSize()!.height * 0.75);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
});
