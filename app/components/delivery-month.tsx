"use client";

import { useEffect, useRef, useState } from "react";
import { useLocalize, useLocale } from "@/app/lib/i18n/client";
import { intlLocales } from "../lib/i18n/routing";
import { formatDate } from "../lib/frontend";

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const belgradeToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());

/**
 * One month from the day of ordering on a single sheet: no paging between months, so every
 * open date is one tap away on a phone. The dates come from the server (route days, 36 h
 * deadline, holidays, closed routes); everything else is disabled.
 */
export function DeliveryMonth({ id, dates, value, onChange }: { id: string; dates: string[]; value: string; onChange: (date: string) => void }) {
  const localize = useLocalize();
  const locale = useLocale();
  // Rendered only after a tap, so the browser clock cannot disagree with server markup.
  const [today] = useState(belgradeToday);
  const sheet = useRef<HTMLDivElement>(null);
  // In the drawer the month opens low in a short scroll area; bring all of it into view.
  useEffect(() => { void sheet.current?.scrollIntoView({ block: "nearest" }); }, []);
  const available = new Set(dates);
  const last = [addDays(today, 31), dates.at(-1) ?? ""].sort().at(-1)!;
  const offset = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const days: string[] = [];
  for (let date = today; date <= last; date = addDays(date, 1)) days.push(date);
  const month = new Intl.DateTimeFormat(intlLocales[locale], { month: "short", timeZone: "UTC" });

  return localize((
    <div ref={sheet} id={id} className="delivery-month" role="region" aria-label="Kalendar dostave">
      <div className="calendar-grid">
        {["Pon", "Uto", "Sre", "Čet", "Pet", "Sub", "Ned"].map((day) => <span className="calendar-weekday" key={day} aria-hidden="true">{day}</span>)}
        {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}
        {days.map((date, index) => (
          <button key={date} type="button" disabled={!available.has(date)} aria-label={formatDate(date, locale)} aria-pressed={date === value} onClick={() => onChange(date)}>
            <span>{Number(date.slice(8))}</span>
            {index === 0 || date.endsWith("-01") ? <small>{month.format(new Date(`${date}T12:00:00Z`)).replace(".", "")}</small> : null}
          </button>
        ))}
      </div>
      <p className="calendar-legend"><span aria-hidden="true" />Slobodni datumi dostave</p>
    </div>
  ));
}
