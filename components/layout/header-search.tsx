"use client";

import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import Form from "next/form";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import { ProductImage } from "@/components/products/product-image";
import { formatMoney } from "@/lib/domain/money";
import { cn } from "@/lib/utils/cn";

export const SEARCH_DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 2;

type SearchItem = { slug: string; name: string; image: string | null; priceCents: number };
type Result = { q: string; status: "ok" | "error"; items: SearchItem[] };

/**
 * Header search box with a live, debounced results dropdown (combobox pattern).
 * Submitting the form still navigates to /products?q=.
 */
export function SearchForm({ className }: { className?: string }) {
  const pathname = usePathname();
  const q = useSearchParams().get("q") ?? "";
  // Remount on route/query change: resets the input to the URL query and closes the panel.
  return (
    <SearchFormInner
      key={`${pathname}?${q}`}
      initialQuery={q}
      className={className}
    />
  );
}

function SearchFormInner({
  initialQuery,
  className,
}: {
  initialQuery: string;
  className?: string;
}) {
  const router = useRouter();
  const inputId = useId();
  const listId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [result, setResult] = useState<Result | null>(null);

  const term = value.trim();
  const searchable = term.length >= MIN_QUERY_LENGTH;
  const visible = open && searchable;
  const current = result && result.q === term ? result : null; // never show a stale response
  const loading = searchable && !current;
  const items = current?.status === "ok" ? current.items : [];
  const viewAllHref = `/products?q=${encodeURIComponent(term)}`;
  const optionCount = items.length > 0 ? items.length + 1 : 0; // + "view all" row
  const optionId = (i: number) => `${listId}-opt-${i}`;
  const activeValid = visible && activeIndex >= 0 && activeIndex < optionCount;

  // Debounced fetch. Cleanup aborts the in-flight request and cancels the timer,
  // and results are keyed by their query, so out-of-order responses are ignored.
  useEffect(() => {
    if (term.length < MIN_QUERY_LENGTH) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/products/search?q=${encodeURIComponent(term)}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { items?: SearchItem[] };
        if (controller.signal.aborted) return;
        setResult({ q: term, status: "ok", items: data.items ?? [] });
      } catch {
        if (controller.signal.aborted) return;
        setResult({ q: term, status: "error", items: [] });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  // Close on outside pointer press.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!formRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };

  const choose = (href: string) => {
    close();
    router.push(href);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (visible) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!searchable) return;
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (optionCount === 0) return;
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((i) => (i < 0 ? (dir === 1 ? 0 : optionCount - 1) : (i + dir + optionCount) % optionCount));
      return;
    }
    if (e.key === "Enter" && activeValid) {
      e.preventDefault();
      choose(activeIndex < items.length ? `/products/${items[activeIndex].slug}` : viewAllHref);
    }
  };

  const onBlur = (e: FocusEvent<HTMLFormElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close();
  };

  const liveMessage = !visible
    ? ""
    : loading
      ? "Searching"
      : current?.status === "error"
        ? "Couldn't load results"
        : items.length === 0
          ? "No products found"
          : `${items.length} ${items.length === 1 ? "result" : "results"} available`;

  const rowClass = (active: boolean) =>
    cn(
      "flex items-center gap-3 px-3 py-2 text-sm text-black hover:bg-brand-50",
      active && "bg-brand-50",
    );

  return (
    <Form
      ref={formRef}
      action="/products"
      role="search"
      onSubmit={close}
      onBlur={onBlur}
      className={cn("w-full sm:relative", className)}
    >
      <label htmlFor={inputId} className="sr-only">
        Search products
      </label>
      <div className="relative">
      <input
        id={inputId}
        name="q"
        type="search"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setActiveIndex(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Search products"
        autoComplete="off"
        role="combobox"
        aria-expanded={visible}
        aria-controls={visible && optionCount > 0 ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeValid ? optionId(activeIndex) : undefined}
        className="h-10 w-full rounded-md border border-line bg-white pr-10 pl-3 text-sm text-black placeholder:text-ink-muted focus-visible:border-brand"
      />
      <button
        type="submit"
        aria-label="Search"
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-brand hover:text-brand-hover"
      >
        <Search aria-hidden className="size-4" />
      </button>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {liveMessage}
      </div>

      {visible ? (
        <div
          onMouseDown={(e) => e.preventDefault()}
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-96 overflow-y-auto rounded-md border border-line bg-white text-black shadow">
          {loading ? (
            <div className="flex items-center gap-2 px-3 py-3 text-sm text-ink-muted">
              <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
              Searching…
            </div>
          ) : current?.status === "error" ? (
            <p className="px-3 py-3 text-sm text-black">Couldn&apos;t load results</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-3 text-sm text-black">No products found</p>
          ) : (
            <ul id={listId} role="listbox" aria-label="Search results">
              {items.map((p, i) => (
                <li key={p.slug} id={optionId(i)} role="option" aria-selected={i === activeIndex}>
                  <Link
                    href={`/products/${p.slug}`}
                    tabIndex={-1}
                    onClick={close}
                    className={rowClass(i === activeIndex)}
                  >
                    <ProductImage
                      src={p.image}
                      alt=""
                      sizes="40px"
                      className="size-10 shrink-0 rounded"
                    />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="shrink-0 font-medium text-brand">
                      {formatMoney(p.priceCents)}
                    </span>
                  </Link>
                </li>
              ))}
              <li
                id={optionId(items.length)}
                role="option"
                aria-selected={items.length === activeIndex}
                className="border-t border-line"
              >
                <Link
                  href={viewAllHref}
                  tabIndex={-1}
                  onClick={close}
                  className={cn(rowClass(items.length === activeIndex), "font-medium text-brand")}
                >
                  <span className="truncate">View all results for “{term}”</span>
                </Link>
              </li>
            </ul>
          )}
        </div>
      ) : null}
    </Form>
  );
}
