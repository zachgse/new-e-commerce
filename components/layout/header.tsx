"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ShoppingCart } from "lucide-react";
import { useCart } from "@/lib/cart/cart-provider";
import { cn } from "@/lib/utils/cn";
import { SearchForm } from "./header-search";
import { Logo } from "./logo";

const SCROLL_THRESHOLD = 30;

function subscribeScroll(cb: () => void) {
  window.addEventListener("scroll", cb, { passive: true });
  return () => window.removeEventListener("scroll", cb);
}
const getScrolled = () => window.scrollY > SCROLL_THRESHOLD;
const getServerScrolled = () => false;

/**
 * Fixed top header. Transparent on "/" until 30px of scroll, solid white
 * elsewhere. Reads usePathname/useSearchParams, so render it inside <Suspense>.
 * `account` is a slot so the account area can be a server component.
 */
export function Header({ account }: { account: ReactNode }) {
  const pathname = usePathname();
  const { count, open: openCart } = useCart();
  const scrolled = useSyncExternalStore(subscribeScroll, getScrolled, getServerScrolled);

  const isHome = pathname === "/";
  const transparent = isHome && !scrolled;

  return (
    <header
      className={cn(
        "fixed inset-x-0 top-0 z-40 transition-colors duration-300",
        transparent ? "bg-transparent text-white" : "bg-white text-black shadow-sm",
      )}
    >
      <div className="mx-auto flex h-(--header-h) max-w-7xl items-center gap-2 px-3 sm:gap-3 sm:px-4">
        <Logo
          className={cn("shrink-0 text-base sm:text-xl", transparent ? "text-white" : "text-brand")}
        />

        <div className="min-w-0 flex-1 md:mx-auto md:max-w-md">
          <SearchForm />
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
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

    </header>
  );
}

/** Static shell shown while the header's URL-dependent parts resolve. */
export function HeaderFallback() {
  return (
    <header className="fixed inset-x-0 top-0 z-40 bg-white shadow-sm">
      <div className="mx-auto flex h-(--header-h) max-w-7xl items-center gap-2 px-3 sm:gap-3 sm:px-4">
        <Logo className="text-brand" />
      </div>
    </header>
  );
}
