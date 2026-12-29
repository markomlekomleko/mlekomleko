import { all } from "../../server/sql";
import { deliveryCityNames, deliveryWeekdaysForCity, getBusinessSettings } from "../../server/settings";
import { addLocalDays, cutoffForDelivery, localDateAt, nextWeekday } from "../../server/time";

/** One change deadline: the delivery it belongs to and the instant changes close. */
export type CutoffSlot = { date: string; weekday: number; cutoffAt: string };
export type CityCutoffs = { city: string; slots: CutoffSlot[] };

/**
 * The top-bar countdowns (spec 19 Nov 2026, §1): per city, the next few deliveries whose
 * change deadline (cutoffHours before the route start) is still ahead, from the same
 * settings, holidays and locked routes the server enforces at checkout and in the account.
 * Every open delivery of the next month goes to the browser: the bar moves on to the next
 * deadline without a reload, and the delivery calendar offers exactly these dates. Cities: Beograd, Novi Sad, then those added in the admin;
 * the bar itself shows at most three (the nearest deadlines).
 */
export async function upcomingCutoffs(now = new Date(), days = 31): Promise<CityCutoffs[]> {
  const settings = await getBusinessSettings();
  const closed = new Set((await all<{ delivery_date: string } & Record<string, unknown>>(
    "SELECT delivery_date FROM deliveries WHERE status != 'open' AND delivery_date >= ?", localDateAt(now),
  )).map((row) => row.delivery_date));
  const end = addLocalDays(localDateAt(now), days);
  return deliveryCityNames(settings).map((city) => {
    const slots: CutoffSlot[] = [];
    for (const weekday of deliveryWeekdaysForCity(settings, city)) {
      let date = nextWeekday(now, weekday);
      for (let guard = 0; guard < 30; guard++, date = addLocalDays(date, 7)) {
        if (settings.holidays.includes(date) || closed.has(date)) continue;
        const cutoffAt = cutoffForDelivery(date, settings.cutoffHours, settings.deliveryLocalTime);
        if (Date.parse(cutoffAt) <= now.getTime()) continue;
        // A month without a single open date still offers the nearest one after it.
        if (date > end && slots.some((slot) => slot.weekday === weekday)) break;
        slots.push({ date, weekday, cutoffAt });
        if (date > end) break;
      }
    }
    slots.sort((a, b) => a.cutoffAt.localeCompare(b.cutoffAt));
    const month = slots.filter((slot) => slot.date <= end);
    return { city, slots: month.length ? month : slots.slice(0, 1) };
  }).filter((entry) => entry.slots.length);
}
