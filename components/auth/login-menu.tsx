"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, LogIn } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { PROVIDERS, useSocialSignIn } from "@/components/auth/social-sign-in";
import {
  LOGIN_NEXT_PARAM,
  LOGIN_PARAM,
  loginHref,
  safeNextPath,
  stripLoginParams,
} from "@/lib/auth/redirect";

/** Maps Better Auth's ?error= codes on the OAuth error redirect to copy. */
function errorMessage(code: string | null): string | null {
  if (!code) return null;
  switch (code.toLowerCase()) {
    case "account_deactivated":
      return "This account has been deactivated.";
    case "account_not_linked":
      return "An account with this email already exists. Sign in with Google instead.";
    case "email_not_found":
    case "email_required":
      return "Your Facebook account doesn't share an email. Use Google, or continue as a guest at checkout.";
    default:
      return "We could not sign you in. Please try again.";
  }
}

/**
 * Header dropdown for logged-out visitors: sign in with Google or Facebook.
 * Also opens when the URL has `?login=1` (see lib/auth/redirect.ts), which is
 * how other pages, server redirects and OAuth errors bring it up.
 */
export function LoginMenu() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const requested = searchParams.has(LOGIN_PARAM);

  const here = pathname + stripLoginParams(search);
  const next = safeNextPath(searchParams.get(LOGIN_NEXT_PARAM), here);
  const urlError = requested ? errorMessage(searchParams.get("error")) : null;
  const { pending, error, signIn } = useSocialSignIn(next, loginHref(pathname, search, next));

  const [manualOpen, setManualOpen] = useState(false);
  const open = manualOpen || requested;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  function close() {
    setManualOpen(false);
    if (requested) router.replace(here, { scroll: false });
  }

  // Opened from a link or redirect: move focus in so keyboard users land on
  // it (focus inside the header also stops it auto-hiding on mobile).
  useEffect(() => {
    if (requested) firstItemRef.current?.focus({ preventScroll: true });
  }, [requested]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  });

  const item =
    "flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-sm text-black hover:bg-brand-50 focus-visible:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50";
  const shownError = error ?? urlError;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => (open ? close() : setManualOpen(true))}
        className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md bg-brand px-3 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
      >
        <LogIn aria-hidden className="size-4" />
        <span className="hidden sm:inline">Login</span>
        <span className="sr-only sm:hidden">Login</span>
        <ChevronDown aria-hidden className="size-4" />
      </button>
      {open ? (
        <div
          id={menuId}
          className="absolute right-0 z-50 mt-2 w-64 rounded-md border border-line bg-white p-1 shadow-lg"
        >
          <p className="px-3 py-2 text-xs text-ink-muted">Sign in to see your orders</p>
          {PROVIDERS.map(({ id, name, Icon }, i) => (
            <button
              key={id}
              ref={i === 0 ? firstItemRef : undefined}
              type="button"
              className={item}
              aria-busy={pending === id}
              disabled={pending !== null}
              onClick={() => signIn(id)}
            >
              {pending === id ? (
                <Spinner className="size-5" label={`Signing in with ${name}`} />
              ) : (
                <Icon className="size-5" />
              )}
              Continue with {name}
            </button>
          ))}
          {shownError ? (
            <p role="alert" className="px-3 py-2 text-xs text-danger">
              {shownError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
