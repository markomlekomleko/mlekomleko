/* eslint-disable @next/next/no-img-element -- Catalog photos are pre-optimised and gallery URLs can come from admin. */

export function ProductGallery({ images, name }: { images: readonly string[]; name: string }) {
  if (!images.length) return null;

  return (
    <div className="product-gallery">
      {images.map((url, index) => (
        <img
          key={url}
          src={url}
          alt={`${name} — fotografija ${index + 2}`}
          width={180}
          height={180}
          loading="lazy"
        />
      ))}
    </div>
  );
}
