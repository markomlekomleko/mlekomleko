"use client";

import { ProductGallery } from "@/app/components/product-gallery";
import { useLocalize, useLocale } from "@/app/lib/i18n/client";
/* eslint-disable @next/next/no-img-element -- Optimised catalog images and admin-managed image URLs are served directly. */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAnalytics } from "../../components/analytics-provider";
import { DeliveryCityPicker } from "../../components/delivery-city-picker";
import { useCart } from "../../components/cart-provider";
import { ProductConfigurator } from "../../components/product-configurator";
import { formatDate, formatDateTime, formatMoney, type DeliveryWindow, type Product } from "../../lib/frontend";

type Selection = { label: string; totalRsd: number; disabled: boolean };

export function ProductDetail({
  product,
  delivery,
  recommendations,
}: {
  product: Product;
  delivery: DeliveryWindow;
  recommendations: Product[];
}) {
  const localize = useLocalize();
  const locale = useLocale();
  const { consent, track } = useAnalytics();
  const sentinel = useRef<HTMLDivElement>(null);
  const addToCart = useRef<() => void>(() => {});
  const trackedProduct = useRef("");
  const [selection, setSelection] = useState<Selection>({ label: "", totalRsd: 0, disabled: true });
  const [barVisible, setBarVisible] = useState(false);

  const { deliverySlot } = useCart();

  useEffect(() => {
    if ((!consent?.analytics && !consent?.marketing) || trackedProduct.current === product.id) return;
    trackedProduct.current = product.id;
    track("view_item", { productId: product.id, productName: product.name, currency: "RSD", value: product.priceRsd, items: [{ item_id: product.id, item_name: product.name, price: product.priceRsd }] });
  }, [product, track, consent]);

  // The buy bar only appears once the real purchase button has scrolled away.
  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setBarVisible(!entry.isIntersecting && entry.boundingClientRect.top < 0),
      { threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return localize((
    <div className="page-shell product-detail-page">
      <nav className="breadcrumbs" aria-label="Putanja">
        <Link href="/">Početna</Link>
        <span aria-hidden="true">/</span>
        <Link href="/#izaberite-mleko">Izaberi svoje mleko</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{product.name}</span>
      </nav>

      <div className="product-detail">
        <div className="product-visual-column">
          <div className="product-detail-media">
            {product.imageUrl ? (
              <img
                src={product.imageUrl}
                alt={product.imageAlt}
                width="1080"
                height="1080"
                fetchPriority="high"
              />
            ) : (
              <div className="product-placeholder">Fotografija uskoro</div>
            )}
          </div>
          <ProductGallery images={product.gallery ?? []} name={product.name} />
          {product.ingredients || product.allergens || Object.keys(product.nutrition ?? {}).length ? <section className="admin-panel"><h2>Deklaracija</h2>{product.ingredients?<p>Sastojci: {product.ingredients}</p>:null}{product.allergens?<p><strong>Alergeni: {product.allergens}</strong></p>:null}{Object.keys(product.nutrition??{}).length?<table><caption>Nutritivne vrednosti na 100 ml/g</caption><tbody>{Object.entries(product.nutrition??{}).map(([key,value])=><tr key={key}><th>{key}</th><td>{value}</td></tr>)}</tbody></table>:null}</section>:null}
          <div className="product-quick-facts">
            <span>
              <strong>Pakovanje</strong>
              {product.unit} · povratna staklena flaša
            </span>
            {product.origin ? (
              <span>
                <strong>Poreklo</strong>
                {product.origin}
              </span>
            ) : null}
          </div>
        </div>

        <div className="product-buy-column">
          {/* The page's one h1 is the product name, at the top of the purchase card and
              joined to the configurator below it. commerce.css hides the configurator's
              own (h3) name and category inside this card, so the name is not announced
              twice. */}
          <div className="product-buy-card">
            <header className="product-buy-head">
              <p className="product-buy-category">{product.category}</p>
              <h1 className="product-buy-title">{product.name}</h1>
            </header>
            <DeliveryCityPicker />
            <ProductConfigurator
              product={product}
              delivery={delivery}
              layout="panel"
              onSelectionChange={(value) => {
                addToCart.current = value.addToCart;
                setSelection((current) =>
                  current.label === value.label &&
                  current.totalRsd === value.totalRsd &&
                  current.disabled === value.disabled
                    ? current
                    : { label: value.label, totalRsd: value.totalRsd, disabled: value.disabled },
                );
              }}
            />
          </div>
          <div ref={sentinel} aria-hidden="true" />
          {/* Same format as the cart and checkout: weekday, date and time in Belgrade. */}
          {deliverySlot ? <>
            <p className="next-delivery">
              Sledeća dostava: <strong>{formatDate(deliverySlot.date, locale)}</strong>
            </p>
            <p className="purchase-footnote">Rok za izmene: {formatDateTime(deliverySlot.cutoffAt, locale)}</p>
          </> : null}
        </div>
      </div>

      <section className="product-story-section" aria-labelledby="opis-title">
        <div>
          <p className="eyebrow">O proizvodu</p>
          <h2 id="opis-title">Šta treba da znaš.</h2>
        </div>
        <div>
          <p className="lead">{product.description || product.shortDescription}</p>
        </div>
      </section>

      {recommendations.length ? (
        <section
          className="section cross-sell-section"
          aria-labelledby="cross-sell-title"
          data-count={recommendations.length}
        >
          <div className="section-head">
            <p className="eyebrow">Još iz naše ponude</p>
            <h2 id="cross-sell-title">Probaj i drugi ukus.</h2>
          </div>
          <div className="offer-grid" data-count={recommendations.length}>
            {recommendations.map((item) => (
              <ProductConfigurator key={item.id} product={item} delivery={delivery} />
            ))}
          </div>
        </section>
      ) : null}

      <div className="buy-bar" data-visible={barVisible && !selection.disabled}>
        <div className="buy-bar-info">
          <small>{selection.label}</small>
          <strong>{formatMoney(selection.totalRsd, locale)}</strong>
        </div>
        <button
          className="button"
          type="button"
          disabled={selection.disabled}
          onClick={() => addToCart.current()}
        >
          Napuni frižider
        </button>
      </div>
    </div>
  ));
}
