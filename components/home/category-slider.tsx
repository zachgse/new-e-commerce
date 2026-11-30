"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronLeft, ChevronRight, LayoutGrid } from "lucide-react";
import type { CatalogCategory } from "@/features/products/types";

const DURATION = 300;

function subscribeResize(cb: () => void) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}
/** Items visible per breakpoint: 2 (mobile), 3 (sm), 4 (lg). */
const getVisible = () => (window.innerWidth >= 1024 ? 4 : window.innerWidth >= 640 ? 3 : 2);
const getServerVisible = () => 2;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function CategoryTile({ category, visible }: { category: CatalogCategory; visible: boolean }) {
  return (
    <Link
      href={`/products?category=${encodeURIComponent(category.name)}`}
      tabIndex={visible ? undefined : -1}
      className="group flex flex-col items-center gap-3 rounded-md px-2"
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-md bg-brand-50">
        {category.image ? (
          <Image
            src={category.image}
            alt=""
            fill
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            className="object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <span className="flex size-full items-center justify-center text-brand-300">
            <LayoutGrid aria-hidden className="size-10" strokeWidth={1.5} />
          </span>
        )}
      </span>
      <span className="text-center text-sm font-medium group-hover:text-brand sm:text-base">
        {category.name}
        <span className="ml-1 text-xs font-normal text-ink-muted">({category.count})</span>
      </span>
    </Link>
  );
}

/**
 * Horizontal category slider that moves one item at a time: the first item
 * leaves and a new one is appended (circular). Uses the Web Animations API so
 * it needs no extra dependency, and skips animation under reduced motion.
 */
export function CategorySlider({ categories }: { categories: CatalogCategory[] }) {
  const visible = useSyncExternalStore(subscribeResize, getVisible, getServerVisible);
  const [order, setOrder] = useState(categories);
  const trackRef = useRef<HTMLUListElement>(null);
  const busy = useRef(false);
  const pendingPrev = useRef(false);

  const itemWidthPct = 100 / visible;
  const canSlide = order.length > visible;

  // After a rotation: clear the forwards-filled animation (next) or play the
  // slide-in (prev), so the swap is visually seamless.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    track.getAnimations().forEach((a) => a.cancel());
    if (pendingPrev.current) {
      pendingPrev.current = false;
      const anim = track.animate(
        [{ transform: `translateX(-${itemWidthPct}%)` }, { transform: "translateX(0)" }],
        { duration: reducedMotion() ? 0 : DURATION, easing: "ease-out" },
      );
      anim.onfinish = () => {
        busy.current = false;
      };
    } else {
      busy.current = false;
    }
  }, [order, itemWidthPct]);

  const next = useCallback(() => {
    const track = trackRef.current;
    if (!track || busy.current) return;
    busy.current = true;
    const rotate = () => setOrder((o) => [...o.slice(1), o[0]]);
    if (reducedMotion()) return rotate();
    const anim = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(-${itemWidthPct}%)` }],
      { duration: DURATION, easing: "ease-in-out", fill: "forwards" },
    );
    anim.onfinish = rotate;
  }, [itemWidthPct]);

  const prev = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    pendingPrev.current = true;
    setOrder((o) => [o[o.length - 1], ...o.slice(0, -1)]);
  }, []);

  // Clone of the first item so the track has no blank gap while sliding left.
  const rendered = canSlide ? [...order, order[0]] : order;

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label="Shop by category"
      className="relative"
      onKeyDown={(e) => {
        if (!canSlide) return;
        if (e.key === "ArrowLeft") prev();
        if (e.key === "ArrowRight") next();
      }}
    >
      <div className="overflow-x-clip">
        <ul ref={trackRef} className="flex will-change-transform">
          {rendered.map((c, i) => {
            const isClone = canSlide && i === rendered.length - 1;
            const isVisible = !canSlide || (i < visible && !isClone);
            return (
              <li
                key={isClone ? `${c.name}-clone` : c.name}
                style={{ flex: `0 0 ${itemWidthPct}%` }}
                aria-hidden={isClone || !isVisible ? true : undefined}
                inert={isClone || !isVisible}
              >
                <CategoryTile category={c} visible={isVisible} />
              </li>
            );
          })}
        </ul>
      </div>
      {canSlide ? (
        <>
          <button
            type="button"
            onClick={prev}
            aria-label="Previous categories"
            className="absolute top-[calc(50%-1.5rem)] -left-2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md bg-brand text-white shadow hover:bg-brand-hover sm:-left-5"
          >
            <ChevronLeft aria-hidden className="size-5" />
          </button>
          <button
            type="button"
            onClick={next}
            aria-label="Next categories"
            className="absolute top-[calc(50%-1.5rem)] -right-2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md bg-brand text-white shadow hover:bg-brand-hover sm:-right-5"
          >
            <ChevronRight aria-hidden className="size-5" />
          </button>
        </>
      ) : null}
    </div>
  );
}
