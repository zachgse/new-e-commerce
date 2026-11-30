"use client";

import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import Form from "next/form";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Menu, Search, ShoppingCart, X } from "lucide-react";
import { useCart } from "@/lib/cart/cart-provider";
import { cn } from "@/lib/utils/cn";
import { Logo } from "./logo";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/products", label: "Products" },
] as const;

const SCROLL_THRESHOLD = 30;

function subscribeScroll(cb: () => void) {
  window.addEventListener("scroll", cb, { passive: true });
  return () => window.removeEventListener("scroll", cb);
}
const getScrolled = () => window.scrollY > SCROLL_THRESHOLD;
const getServerScrolled = () => false;

function SearchForm({ className, onSubmit }: { className?: string; onSubmit?: () => void }) {
  const q = useSearchParams().get("q") ?? "";
  const inputId = useId();
  return (
    <Form
      action="/products"
      role="search"
      onSubmit={onSubmit}
      className={cn("relative w-full", className)}
    >
      <label htmlFor={inputId} className="sr-only">
        Search products
      </label>
      <input
        key={q}
        id={inputId}
        name="q"
        type="search"
        defaultValue={q}
        placeholder="Search products"
        autoComplete="off"
        className="h-10 w-full rounded-md border border-line bg-white pr-10 pl-3 text-sm text-black placeholder:text-ink-muted focus-visible:border-brand"
      />
      <button
        type="submit"
        aria-label="Search"
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-brand hover:text-brand-hover"
      >
        <Search aria-hidden className="size-4" />
      </button>
    </Form>
  );
}

/**
 * Fixed top header. Transparent on "/" until 30px of scroll, solid white
 * elsewhere. Reads usePathname/useSearchParams, so render it inside <Suspense>.
 * `account` is a slot so the account area can be a server component.
 */
export function Header({ account }: { account: ReactNode }) {
  const pathname = usePathname();
  const { count, open: openCart } = useCart();
  const [menuOpen, setMenuOpen] = useState(false);
  const scrolled = useSyncExternalStore(subscribeScroll, getScrolled, getServerScrolled);

  const isHome = pathname === "/";
  const transparent = isHome && !scrolled && !menuOpen;

  // Close the mobile menu on Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  return (
    <header
      className={cn(
        "fixed inset-x-0 top-0 z-40 transition-colors duration-300",
        transparent ? "bg-transparent text-white" : "bg-white text-black shadow-sm",
      )}
    >
      <div className="mx-auto flex h-(--header-h) max-w-7xl items-center gap-3 px-4">
        <button
          type="button"
          className="-ml-2 inline-flex size-10 items-center justify-center rounded-md hover:bg-black/10 md:hidden"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          onClick={() => setMenuOpen((v) => !v)}
        >
          {menuOpen ? <X aria-hidden className="size-5" /> : <Menu aria-hidden className="size-5" />}
        </button>

        <Logo className={transparent ? "text-white" : "text-brand"} />

        <nav aria-label="Main" className="ml-2 hidden items-center gap-1 lg:flex">
          {NAV.map((item) => {
            const active =
              item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "rounded-md px-3 py-2 text-sm font-medium hover:bg-black/10",
                  active && "underline decoration-2 underline-offset-8",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="mx-auto hidden w-full max-w-md md:block">
          <SearchForm />
        </div>

        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <button
            type="button"
            onClick={openCart}
            aria-label={count > 0 ? `Open cart, ${count} items` : "Open cart"}
            className="relative inline-flex size-10 items-center justify-center rounded-md hover:bg-black/10"
          >
            <ShoppingCart aria-hidden className="size-5" />
            {count > 0 ? (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 flex min-w-5 items-center justify-center rounded-full bg-brand px-1 text-xs font-semibold text-white ring-2 ring-white"
              >
                {count > 99 ? "99+" : count}
              </span>
            ) : null}
          </button>
          {account}
        </div>
      </div>

      {menuOpen ? (
        <div
          id="mobile-menu"
          className="border-t border-line bg-white px-4 py-3 text-black md:hidden"
        >
          <SearchForm onSubmit={() => setMenuOpen(false)} />
          <nav aria-label="Mobile" className="mt-3 flex flex-col">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                aria-current={pathname === item.href ? "page" : undefined}
                className="rounded-md px-3 py-2.5 text-sm font-medium hover:bg-brand-50 aria-[current=page]:text-brand"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      ) : null}
    </header>
  );
}

/** Static shell shown while the header's URL-dependent parts resolve. */
export function HeaderFallback() {
  return (
    <header className="fixed inset-x-0 top-0 z-40 bg-white shadow-sm">
      <div className="mx-auto flex h-(--header-h) max-w-7xl items-center gap-3 px-4">
        <Logo className="text-brand" />
      </div>
    </header>
  );
}
