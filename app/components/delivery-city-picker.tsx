"use client";

import { useId } from "react";
import { useLocalize, useLocale } from "@/app/lib/i18n/client";
import { translate } from "../lib/i18n/translate";
import { formatDate } from "../lib/frontend";
import { useCart } from "./cart-provider";

const WEEKDAYS = ["nedelja", "ponedeljak", "utorak", "sreda", "četvrtak", "petak", "subota"];

/**
 * Where the milk goes, asked before anything shows a delivery date: each city has its own
 * route days (Novi Sad only Fridays), so a date without a city could be wrong. The choice
 * lives in the cart and follows the customer to the drawer, the cart page and checkout.
 */
export function DeliveryCityPicker({ withDates = false, recurring = false }: {
  /** Also offer the city's next open delivery dates (cart drawer and cart page). */
  withDates?: boolean;
  recurring?: boolean;
}) {
  const localize = useLocalize();
  const locale = useLocale();
  const id = useId();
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
              <button key={city} type="button" aria-pressed={deliveryCity === city} onClick={() => setDeliveryCity(city)}>
                <span>{city}</span>{" "}
                <small>{days.map((day) => translate(WEEKDAYS[day], locale)).join(translate(" i ", locale))}</small>
              </button>
            );
          })}
        </div>
      </fieldset>
      {withDates && deliverySlot ? (
        <div className="field">
          <label htmlFor={id}>{recurring ? "Datum prve dostave" : "Datum dostave"}</label>
          <select id={id} value={deliverySlot.date} onChange={(event) => setDeliveryDate(event.target.value)}>
            {deliverySlots.map((slot) => <option key={slot.date} value={slot.date}>{formatDate(slot.date, locale)}</option>)}
          </select>
        </div>
      ) : null}
    </div>
  ));
}
