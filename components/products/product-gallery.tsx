import { ProductImage } from "./product-image";

/**
 * Gallery for the single-image model (multiple images are deferred). Takes a
 * list so it can grow without changing callers.
 */
export function ProductGallery({ images, name }: { images: string[]; name: string }) {
  const main = images[0] ?? null;
  return (
    <div className="flex flex-col gap-3">
      <ProductImage
        src={main}
        alt={name}
        priority
        sizes="(min-width: 1024px) 50vw, 100vw"
        className="rounded-md"
      />
    </div>
  );
}
