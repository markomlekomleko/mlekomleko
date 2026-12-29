"use client";

import { useId, useState } from "react";
import { useLocalize, useLocale } from "@/app/lib/i18n/client";
import { translate } from "../lib/i18n/translate";
import { formatDate } from "../lib/frontend";
import { useCart } from "./cart-provider";
import { DeliveryMonth } from "./delivery-month";

const WEEKDAYS = ["nedelja", "ponedeljak", "utorak", "sreda", "četvrtak", "petak", "subota"];

/**
 * Where the milk goes, asked before anything shows a delivery date: each city has its own
 * route days (Novi Sad only Fridays), so a date without a city could be wrong. The choice
 * lives in the cart and follows the customer to the drawer, the cart page and checkout.
 * Picking a city opens the month right away (client request, 29 Dec 2026); the nearest
 * date is already chosen, so nobody is blocked by it.
 */
export function DeliveryCityPicker({ recurring }: {
  /** Whether the cart holds a subscription; left out in the shop, where both are on offer. */
  recurring?: boolean;
}) {
  const localize = useLocalize();
  const locale = useLocale();
  const id = useId();
  const [open, setOpen] = useState(false);
  const { ready, deliveryCities, deliveryCity, setDeliveryCity, deliverySlots, deliverySlot, setDeliveryDate } = useCart();
  if (!deliveryCities.length) return null;

  return localize((
    <div className="delivery-city">
      <fieldset className="delivery-city-choices" disabled={!ready}>
        <legend>Gde dostavljamo?</legend>
        <div className="choice-row">
          {deliveryCities.map(({ city, slots }) => {
            const days = [...new Set(slots.map((slot) => slot.weekday))].sort();
            return (
              <button key={city} type="button" aria-pressed={deliveryCity === city} onClick={() => { if (city !== deliveryCity) setDeliveryCity(city); setOpen(true); }}>
                <span>{city}</span>{" "}
                <small>{days.map((day) => translate(WEEKDAYS[day], locale)).join(translate(" i ", locale))}</small>
              </button>
            );
          })}
        </div>
      </fieldset>
      {deliverySlot ? (
        <div className="field delivery-city-date">
          <span>{recurring === undefined ? "Datum dostave (kod pretplate: prve dostave)" : recurring ? "Datum prve dostave" : "Datum dostave"}</span>
          <button className="calendar-toggle" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <strong>{formatDate(deliverySlot.date, locale)}</strong><span>{open ? "Zatvori" : "Promeni"}</span>
          </button>
          {open ? <DeliveryMonth key={deliveryCity} id={id} dates={deliverySlots.map((slot) => slot.date)} value={deliverySlot.date} onChange={(date) => { setDeliveryDate(date); setOpen(false); }} /> : null}
        </div>
      ) : null}
    </div>
  ));
}
