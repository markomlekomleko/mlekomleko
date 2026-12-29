"use client";

import { useState } from "react";
import { useLocalize } from "@/app/lib/i18n/client";
import { MAX_QUANTITY } from "../lib/frontend";

/** Quantity in the cart: large − / + for a thumb, and a field that can be cleared and retyped. */
export function QuantityStepper({ name, value, min, onChange }: { name: string; value: number; min: number; onChange: (value: number) => void }) {
  const localize = useLocalize();
  // What is being typed, kept until it is a valid quantity; null shows the saved value.
  const [draft, setDraft] = useState<string | null>(null);
  const step = (next: number) => { setDraft(null); onChange(next); };

  return localize((
    <div className="quantity-stepper">
      <button type="button" aria-label={`Smanji količinu za ${name}`} disabled={value <= min} onClick={() => step(value - 1)}>−</button>
      <input
        type="number"
        aria-label={`Količina za ${name}`}
        min={min}
        max={MAX_QUANTITY}
        step={1}
        inputMode="numeric"
        value={draft ?? value}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = Number(event.target.value);
          if (Number.isInteger(next) && next >= min && next <= MAX_QUANTITY) onChange(next);
        }}
        onBlur={() => setDraft(null)}
      />
      <button type="button" aria-label={`Povećaj količinu za ${name}`} disabled={value >= MAX_QUANTITY} onClick={() => step(value + 1)}>+</button>
    </div>
  ));
}
