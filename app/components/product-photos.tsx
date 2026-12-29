"use client";

/* eslint-disable @next/next/no-img-element -- Catalog photos are pre-optimised and gallery URLs can come from admin. */

import { useRef, useState } from "react";
import { useLocalize } from "@/app/lib/i18n/client";

/**
 * The main photo with its thumbnails right below. Swipe is the browser's own scroll
 * snapping; a tap on a thumbnail scrolls to it. It never moves by itself.
 */
export function ProductPhotos({ images, alt, name, href, eager = false }: {
  images: readonly string[];
  alt: string;
  name: string;
  /** On a shop card the photo still leads to the product page. */
  href?: string;
  eager?: boolean;
}) {
  const localize = useLocalize();
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  return localize((
    <div className="product-photos">
      <div
        ref={track}
        className="product-photos-track"
        role="group"
        aria-label={`Fotografije: ${name}`}
        // Without links inside, the arrow keys need the strip itself to be focusable.
        tabIndex={images.length > 1 && !href ? 0 : undefined}
        onScroll={(event) => {
          const { scrollLeft, clientWidth } = event.currentTarget;
          if (clientWidth) setActive(Math.min(images.length - 1, Math.max(0, Math.round(scrollLeft / clientWidth))));
        }}
      >
        {images.map((src, index) => {
          const photo = <img src={src} alt={index ? `${name} — fotografija ${index + 1}` : alt} width={1200} height={1200} loading={eager && !index ? "eager" : "lazy"} fetchPriority={eager && !index ? "high" : undefined} draggable={false} />;
          return href
            ? <a key={src} href={href} aria-label={`Detalji: ${name}`} tabIndex={index ? -1 : undefined} aria-hidden={index ? true : undefined}>{photo}</a>
            : <div key={src}>{photo}</div>;
        })}
      </div>
      {images.length > 1 ? (
        <div className="product-photos-thumbs">
          {images.map((src, index) => (
            <button key={src} type="button" aria-label={`Prikaži fotografiju ${index + 1}`} aria-pressed={active === index} onClick={() => track.current?.scrollTo({ left: index * track.current.clientWidth })}>
              <img src={src} alt="" width={72} height={72} loading="lazy" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ));
}
