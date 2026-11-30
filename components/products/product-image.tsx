import Image from "next/image";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils/cn";

/**
 * Product image with a placeholder when none is set. next/image serves
 * local .svg files unoptimized automatically; remote/uploaded rasters are
 * optimized when allowed by next.config images settings.
 */
export function ProductImage({
  src,
  alt,
  sizes,
  priority,
  className,
}: {
  src: string | null;
  alt: string;
  sizes: string;
  priority?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("relative aspect-square overflow-hidden bg-brand-50", className)}>
      {src ? (
        <Image
          src={src}
          alt={alt}
          fill
          sizes={sizes}
          priority={priority}
          className="object-cover"
        />
      ) : (
        <div
          className="flex size-full items-center justify-center text-brand-300"
          role="img"
          aria-label={`${alt} (no image)`}
        >
          <ImageOff aria-hidden className="size-10" strokeWidth={1.5} />
        </div>
      )}
    </div>
  );
}
