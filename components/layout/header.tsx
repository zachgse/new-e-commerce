"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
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

/** Mobile only: hide the header after this long without scroll/touch/keyboard activity. */
const IDLE_HIDE_MS = 800;
const MOBILE_QUERY = "(max-width: 767px)"; // below Tailwind `md`

/**
 * Returns true when the header should slide out of view: on mobile, scrolled
 * past the threshold, idle for IDLE_HIDE_MS, and nothing inside the header has
 * focus (e.g. the search input). Any activity shows it again.
 */
function useIdleHidden(headerRef: RefObject<HTMLElement | null>) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const mobile = window.matchMedia(MOBILE_QUERY);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tryHide = () => {
      const header = headerRef.current;
      if (!mobile.matches || window.scrollY <= SCROLL_THRESHOLD) return;
      if (header?.contains(document.activeElement)) return;
      setHidden(true);
    };

    const onActivity = () => {
      setHidden(false);
      clearTimeout(timer);
      timer = setTimeout(tryHide, IDLE_HIDE_MS);
    };

    const events = ["scroll", "touchstart", "pointerdown", "keydown", "focusin"] as const;
    for (const e of events) window.addEventListener(e, onActivity, { passive: true });
    mobile.addEventListener("change", onActivity);
    timer = setTimeout(tryHide, IDLE_HIDE_MS);

    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, onActivity);
      mobile.removeEventListener("change", onActivity);
    };
  }, [headerRef]);

  return hidden;
}

/**
 * Fixed top header. Transparent on "/" until 30px of scroll, solid white
 * elsewhere. On mobile it slides away after a short idle period and returns
 * on any scroll/touch/key activity. Reads usePathname/useSearchParams, so render it inside <Suspense>.
 * `account` is a slot so the account area can be a server component.
 */
export function Header({ account }: { account: ReactNode }) {
  const pathname = usePathname();
  const { count, open: openCart } = useCart();
  const scrolled = useSyncExternalStore(subscribeScroll, getScrolled, getServerScrolled);
  const headerRef = useRef<HTMLElement>(null);
  const hidden = useIdleHidden(headerRef);

  const isHome = pathname === "/";
  const transparent = isHome && !scrolled;

  return (
    <header
      ref={headerRef}
      className={cn(
        // Tailwind 4's translate-* utilities set the CSS `translate` property
        // (not `transform`), so `translate` must be in the transition list.
        "fixed inset-x-0 top-0 z-40 transition-[background-color,color,box-shadow,translate]",
        transparent ? "bg-transparent text-white" : "bg-white text-black shadow-sm",
        // Hide: after IDLE_HIDE_MS, a slow 500ms glide up. Show: quick 300ms slide down.
        hidden
          ? "max-md:-translate-y-full duration-500 ease-in-out"
          : "duration-300 ease-out",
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
