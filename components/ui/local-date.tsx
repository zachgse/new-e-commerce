"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

function format(iso: string, timeZone: string | undefined, withTime: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" } : {}),
    timeZone,
  }).format(date);
}

/**
 * Renders a UTC timestamp in the viewer's own timezone (NFR-10). The server
 * render (and hydration pass) uses UTC; React then swaps in the browser
 * timezone without a hydration mismatch.
 */
export function LocalDate({
  value,
  withTime = false,
  className,
}: {
  value: string;
  withTime?: boolean;
  className?: string;
}) {
  const text = useSyncExternalStore(
    noopSubscribe,
    () => format(value, undefined, withTime),
    () => `${format(value, "UTC", withTime)}${withTime ? " UTC" : ""}`,
  );
  return (
    <time dateTime={value} className={className}>
      {text}
    </time>
  );
}
