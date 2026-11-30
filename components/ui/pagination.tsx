import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils/cn";

/** Page numbers to show: first, last, and a window around the current page. */
function pageList(page: number, total: number): Array<number | "gap"> {
  const pages = new Set<number>([1, total, page - 1, page, page + 1]);
  const sorted = [...pages]
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push("gap");
    out.push(p);
  });
  return out;
}

const item =
  "inline-flex h-9 min-w-9 items-center justify-center rounded-md px-2 text-sm transition-colors";
const disabledCls = "pointer-events-none opacity-40";

/** Link-based pagination; page state lives in the URL via `hrefForPage`. */
export function Pagination({
  page,
  totalPages,
  hrefForPage,
  className,
}: {
  page: number;
  totalPages: number;
  hrefForPage: (page: number) => string;
  className?: string;
}) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label="Pagination" className={cn("flex justify-center", className)}>
      <ul className="flex flex-wrap items-center gap-1">
        <li>
          <Link
            href={hrefForPage(Math.max(1, page - 1))}
            aria-label="Previous page"
            aria-disabled={page <= 1}
            tabIndex={page <= 1 ? -1 : undefined}
            className={cn(item, "hover:bg-brand-50", page <= 1 && disabledCls)}
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Link>
        </li>
        {pageList(page, totalPages).map((p, i) =>
          p === "gap" ? (
            <li key={`gap-${i}`} aria-hidden className="px-1 text-ink-muted">
              …
            </li>
          ) : (
            <li key={p}>
              <Link
                href={hrefForPage(p)}
                aria-label={`Page ${p}`}
                aria-current={p === page ? "page" : undefined}
                className={cn(
                  item,
                  p === page ? "bg-brand text-white" : "hover:bg-brand-50",
                )}
              >
                {p}
              </Link>
            </li>
          ),
        )}
        <li>
          <Link
            href={hrefForPage(Math.min(totalPages, page + 1))}
            aria-label="Next page"
            aria-disabled={page >= totalPages}
            tabIndex={page >= totalPages ? -1 : undefined}
            className={cn(
              item,
              "hover:bg-brand-50",
              page >= totalPages && disabledCls,
            )}
          >
            <ChevronRight aria-hidden className="size-4" />
          </Link>
        </li>
      </ul>
    </nav>
  );
}
