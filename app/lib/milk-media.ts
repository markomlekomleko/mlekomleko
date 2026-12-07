export type MilkKind = "cow" | "goat";

export function milkKind(product: { slug: string; name: string }): MilkKind | null {
  const text = `${product.slug} ${product.name}`.toLowerCase();
  if (/koz/.test(text)) return "goat";
  if (/krav/.test(text)) return "cow";
  return null;
}

export const cowMilkPhoto = {
  src: "/images/catalog/kravlje-mleko-foto-1.webp",
  alt: "Staklena flaša kravljeg mleka sa belim čepom",
  gallery: [
    "/images/catalog/kravlje-mleko-foto-2.webp",
    "/images/catalog/kravlje-mleko-foto-3.webp",
  ],
} as const;
export const goatMilkPhoto = {
  src: "/images/catalog/kozje-mleko-foto-1.webp",
  alt: "Staklena flaša kozjeg mleka sa crnim čepom",
  gallery: [
    "/images/catalog/kozje-mleko-foto-2.webp",
    "/images/catalog/kozje-mleko-foto-3.webp",
  ],
} as const;

const legacyMilkImage = /^\/images\/(?:catalog|demo)\/(kravlje|kozje)-mleko(?:-v2|-studio)?\.(?:webp|avif|jpe?g)$/;

export function isBundledMilkImage(url: string) {
  return legacyMilkImage.test(url) || /^\/images\/karusel\/(?:kravlje|kozje)-/.test(url);
}

export function storefrontMilkImage(url: string) {
  const bundled = url.match(legacyMilkImage);
  if (bundled) return bundled[1] === "kravlje" ? cowMilkPhoto.src : goatMilkPhoto.src;
  return isBundledMilkImage(url) ? "" : url;
}
