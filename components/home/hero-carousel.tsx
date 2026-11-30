"use client";

import { useCallback, useEffect, useId, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";

export type HeroSlide = {
  image: string;
  title: string;
  description: string;
  cta: { label: string; href: string };
};

const AUTOPLAY_MS = 6000;

const REDUCED = "(prefers-reduced-motion: reduce)";
function subscribeReduced(cb: () => void) {
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
const getReduced = () => window.matchMedia(REDUCED).matches;
const getServerReduced = () => true; // no autoplay until hydrated

/**
 * Full-width hero carousel. Crossfade transition, prev/next, rectangular page
 * indicators, autoplay (paused on hover/focus/manual pause, off under
 * prefers-reduced-motion). Inactive slides are inert and hidden from AT.
 */
export function HeroCarousel({ slides }: { slides: HeroSlide[] }) {
  const [index, setIndex] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const reduced = useSyncExternalStore(subscribeReduced, getReduced, getServerReduced);
  const regionId = useId();
  const count = slides.length;

  const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count]);

  const playing = !reduced && !userPaused && !hovering && !focusWithin && count > 1;
  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => setIndex((i) => (i + 1) % count), AUTOPLAY_MS);
    return () => window.clearTimeout(t);
  }, [playing, index, count]);

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured promotions"
      className="hero-overlap relative h-[26rem] w-full overflow-hidden bg-brand-900 text-white sm:h-[32rem] lg:h-[36rem]"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocusWithin(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") go(index - 1);
        if (e.key === "ArrowRight") go(index + 1);
      }}
    >
      <div id={regionId} aria-live={playing ? "off" : "polite"} className="size-full">
        {slides.map((s, i) => {
          const active = i === index;
          return (
            <div
              key={s.image}
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${count}`}
              aria-hidden={!active}
              inert={!active}
              className={cn(
                "absolute inset-0 transition-opacity duration-700 ease-in-out",
                active ? "z-10 opacity-100" : "z-0 opacity-0",
              )}
            >
              <Image
                src={s.image}
                alt=""
                fill
                priority={i === 0}
                sizes="100vw"
                className="object-cover"
              />
              {/* Dark scrims keep white header text and slide copy legible. */}
              <div aria-hidden className="absolute inset-0 bg-linear-to-b from-black/55 via-black/15 to-black/50" />
              <div className="relative mx-auto flex h-full max-w-6xl flex-col justify-center gap-4 px-6 pt-16 sm:px-10">
                <h2 className="max-w-xl text-3xl leading-tight font-bold sm:text-5xl">{s.title}</h2>
                <p className="max-w-md text-base text-white/90 sm:text-lg">{s.description}</p>
                <div>
                  <Link
                    href={s.cta.href}
                    className={buttonClasses({ size: "lg", className: "mt-2 border border-white/30" })}
                  >
                    {s.cta.label}
                    <ChevronRight aria-hidden className="size-4" />
                  </Link>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {count > 1 ? (
        <>
          <button
            type="button"
            onClick={() => go(index - 1)}
            aria-label="Previous slide"
            aria-controls={regionId}
            className="absolute top-1/2 left-2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-md bg-black/40 text-white hover:bg-black/60 sm:left-4"
          >
            <ChevronLeft aria-hidden className="size-5" />
          </button>
          <button
            type="button"
            onClick={() => go(index + 1)}
            aria-label="Next slide"
            aria-controls={regionId}
            className="absolute top-1/2 right-2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-md bg-black/40 text-white hover:bg-black/60 sm:right-4"
          >
            <ChevronRight aria-hidden className="size-5" />
          </button>

          <div className="absolute inset-x-0 bottom-4 z-20 flex items-center justify-center gap-3">
            <div className="flex items-center gap-2" role="group" aria-label="Choose slide">
              {slides.map((s, i) => (
                <button
                  key={s.image}
                  type="button"
                  onClick={() => go(i)}
                  aria-label={`Go to slide ${i + 1}`}
                  aria-current={i === index ? "true" : undefined}
                  className="group flex h-6 items-center px-0.5"
                >
                  <span
                    className={cn(
                      "block h-1.5 rounded-xs transition-all duration-300",
                      i === index ? "w-8 bg-white" : "w-4 bg-white/50 group-hover:bg-white/80",
                    )}
                  />
                </button>
              ))}
            </div>
            {!reduced ? (
              <button
                type="button"
                onClick={() => setUserPaused((p) => !p)}
                aria-label={userPaused ? "Start autoplay" : "Pause autoplay"}
                className="flex size-7 items-center justify-center rounded-md bg-black/40 text-white hover:bg-black/60"
              >
                {userPaused ? (
                  <Play aria-hidden className="size-3.5" />
                ) : (
                  <Pause aria-hidden className="size-3.5" />
                )}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
