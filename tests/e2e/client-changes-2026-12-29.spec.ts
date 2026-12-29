import { expect, test } from "@playwright/test";
import { cyr } from "./cyr";
import { acceptNecessary, freshIp, noHorizontalScroll, rsd } from "./tp-helpers";

test("gift block, per-litre prices, photos and the goat card in the shop", async ({ page, context }) => {
  await freshIp(context);
  await page.goto("/prodavnica");
  await acceptNecessary(page);
  const card = page.locator(".configurator:not(.goat-waitlist)").first();
  await expect(card.locator(".purchase-type strong")).toContainText(["250 RSD", "350 RSD"]);
  const gift = card.locator(".subscriber-gift");
  await expect(gift).toContainText(cyr("Posle 12 dostava, mi častimo!"));
  const total = card.locator(".configurator-package-total");
  await expect(total).toContainText(rsd(3400));
  await card.getByRole("button", { name: cyr("8 L"), exact: true }).click();
  await expect(gift).toBeVisible();
  await expect(total).toContainText(rsd(9400));
  await card.getByRole("button", { name: cyr("Jednokratna kupovina") }).click();
  await expect(gift).toHaveCount(0);
  await expect(card.locator(".configurator-actions .button")).toHaveCSS("background-color", "rgb(184, 93, 36)");

  const thumbs = card.locator(".product-photos-thumbs button");
  await expect(thumbs).toHaveCount(3);
  await thumbs.nth(2).click();
  await expect(thumbs.nth(2)).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(4000); // never turns by itself
  await expect(thumbs.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".goat-waitlist").getByRole("button", { name: cyr("Javi mi kad stigne") })).toBeVisible();
  await noHorizontalScroll(page, "shop");
});

test("quantity is edited in the drawer with the steps and by typing", async ({ page, context }) => {
  await freshIp(context);
  await page.goto("/prodavnica");
  await acceptNecessary(page);
  await page.locator(".configurator-actions button").first().click();
  const drawer = page.locator(".cart-drawer");
  const input = drawer.getByRole("spinbutton");
  await expect(input).toHaveValue("2");
  await expect(drawer.locator(".quantity-stepper button").first()).toBeDisabled();
  await drawer.locator(".quantity-stepper button").last().click();
  await expect(input).toHaveValue("3");
  await expect(drawer.locator(".summary-total")).toContainText(rsd(4400));
  await input.fill("");
  await input.fill("12");
  await expect(drawer.locator(".summary-total")).toContainText(rsd(13400));
  await input.fill("1"); // below the minimum: not saved, and the field returns to the last valid value
  await input.blur();
  await expect(input).toHaveValue("12");
  for (const control of await drawer.locator(".quantity-stepper button").all()) expect((await control.boundingBox())!.width).toBeGreaterThanOrEqual(44);
});
