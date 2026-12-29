"use client";

import { useLocalize } from "@/app/lib/i18n/client";

const Bottle = () => (
  <>
    <path d="M-7 -39h14v9c0 7 9 11 9 23v39a6 6 0 0 1-6 6h-20a6 6 0 0 1-6-6V-7c0-12 9-16 9-23z" fill="#fff" stroke="#353a4a" strokeWidth="2.2" strokeLinejoin="round" />
    <path d="M-13.5 -6c1-6 6-9 7.5-14h12c1.5 5 6.5 8 7.5 14v37a4 4 0 0 1-4 4h-19a4 4 0 0 1-4-4z" fill="#fbf5e6" />
    <path d="M-9 2v24" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
    <rect x="-9.5" y="-46" width="19" height="8.5" rx="2.5" fill="#fff" stroke="#353a4a" strokeWidth="2.2" />
    <path d="M-5.5 -41.7q5.5 3.5 11 0" fill="none" stroke="#357f94" strokeWidth="2.2" strokeLinecap="round" />
  </>
);
const star = "M0 -7 1.8 -1.8 7 0 1.8 1.8 0 7 -1.8 1.8 -7 0 -1.8 -1.8z";

/** The loyalty gift, a thank-you that belongs to the subscription (12 completed deliveries). */
export function SubscriberGift() {
  const localize = useLocalize();
  return localize((
    <div className="subscriber-gift">
      <svg viewBox="0 0 104 112" aria-hidden="true" focusable="false">
        <g transform="translate(32 64) rotate(9)"><Bottle /></g>
        <g transform="translate(72 64) rotate(-9)"><Bottle /></g>
        <g fill="#b85d24">
          <path d={star} transform="translate(52 12) scale(1.25)" />
          <path d={star} transform="translate(12 22) scale(.8)" />
          <path d={star} transform="translate(94 24) scale(.8)" />
        </g>
      </svg>
      <div>
        <p className="subscriber-gift-label">Poklon za pretplatnike</p>
        <p className="subscriber-gift-title">Posle 12 dostava, mi častimo!</p>
        <p className="subscriber-gift-text">Dobijaš <strong>2 litra mleka</strong> i <strong>besplatnu dostavu</strong>.</p>
      </div>
    </div>
  ));
}
