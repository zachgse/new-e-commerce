import { STORE_TIME_ZONE } from "@/lib/domain/constants";

// Pure helpers (client + server) for Asia/Manila calendar days.

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: STORE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const dateTimeFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: STORE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const weekdayFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: STORE_TIME_ZONE,
  weekday: "long",
});

/** YYYY-MM-DD in Asia/Manila. */
export function manilaDay(date: Date = new Date()): string {
  return dayFormat.format(date);
}

export function manilaWeekday(date: Date = new Date()): string {
  return weekdayFormat.format(date);
}

/** "YYYY-MM-DD HH:mm" in Asia/Manila. */
export function formatManilaDateTime(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return Number.isNaN(d.getTime()) ? "" : dateTimeFormat.format(d);
}
