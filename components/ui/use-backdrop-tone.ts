"use client";

import { useEffect, useState, type RefObject } from "react";
import { usePathname } from "next/navigation";

export type BackdropTone = "light" | "dark";

const DARK_LUMINANCE_THRESHOLD = 0.5;

let probe: CanvasRenderingContext2D | null | undefined;

/** Resolve any CSS color (rgb, oklch, lab, ...) to sRGB channels through a 1px canvas. */
function toRgba(color: string): [number, number, number, number] | null {
  if (probe === undefined) {
    probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (probe) {
      probe.canvas.width = 1;
      probe.canvas.height = 1;
    }
  }
  if (!probe) return null;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a];
}

function luminance(r: number, g: number, b: number): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Tone of the page behind the element's center, or null when it can't be determined. */
function measure(target: HTMLElement, ignoreSelector: string | undefined): BackdropTone | null {
  const rect = target.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = document
    .elementsFromPoint(x, y)
    .find((el) => !target.contains(el) && !(ignoreSelector && el.closest(ignoreSelector)));

  for (let el: Element | null = hit ?? document.body; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    // Gradients and images: unknown, keep the current variant.
    if (style.backgroundImage !== "none") return null;
    const bg = style.backgroundColor;
    if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
    const rgba = toRgba(bg);
    if (!rgba) return null;
    if (rgba[3] < 13) continue; // effectively transparent
    return luminance(rgba[0], rgba[1], rgba[2]) < DARK_LUMINANCE_THRESHOLD ? "dark" : "light";
  }
  return "light"; // nothing painted: the canvas is white
}

/**
 * Whether the page behind a (fixed) element is light or dark. Defaults to "light" on the
 * server and first render; detection runs after mount. `recheckKey` forces a re-measure
 * when something the hook can't observe changes (e.g. a panel opening).
 */
export function useBackdropTone(
  ref: RefObject<HTMLElement | null>,
  options: { ignoreSelector?: string; recheckKey?: unknown } = {},
): BackdropTone {
  const { ignoreSelector, recheckKey } = options;
  const pathname = usePathname();
  const [tone, setTone] = useState<BackdropTone>("light");

  useEffect(() => {
    let frame = 0;
    const run = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      const next = measure(el, ignoreSelector);
      if (next) setTone((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };

    schedule();
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
    };
  }, [ref, ignoreSelector, pathname, recheckKey]);

  return tone;
}

/**
 * Class strings shared by both assistants. The toggle reads its own `data-tone`; everything in the
 * panel reads the panel root's `data-tone` through the `tone` group (root needs `group/tone`).
 * Light: brand fill with white text. Dark: white fill with brand text and a brand border.
 */
const DARK = "group-data-[tone=dark]/tone:";

export const assistantTone = {
  toggle:
    "fixed right-5 bottom-5 z-40 inline-flex size-14 cursor-pointer items-center justify-center rounded-full border-2 border-transparent bg-brand text-white shadow-xl transition-colors duration-300 select-none hover:bg-brand-hover active:bg-brand-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand data-[tone=dark]:border-brand data-[tone=dark]:bg-white data-[tone=dark]:text-brand data-[tone=dark]:hover:bg-brand-50 data-[tone=dark]:active:bg-brand-100 data-[tone=dark]:focus-visible:outline-white",
  panelRoot: "group/tone",
  header: `border-b-2 border-brand bg-brand text-white transition-colors duration-300 ${DARK}bg-white ${DARK}text-brand`,
  headerButton: `hover:bg-brand-hover ${DARK}hover:bg-brand-50`,
  userBubble: `border-2 border-brand bg-brand text-white ${DARK}bg-white ${DARK}text-brand`,
  solidButton: `border-2 border-brand ${DARK}bg-white ${DARK}text-brand ${DARK}hover:bg-brand-50 ${DARK}active:bg-brand-100`,
} as const;
