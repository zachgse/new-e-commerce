"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { loginHref } from "@/lib/auth/redirect";

/**
 * Opens the header's login dropdown on the current page (adds `?login=1`).
 * `next` is where to land after sign-in; defaults to the current page.
 */
export function LoginLink({
  next,
  className,
  children,
}: {
  next?: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        const { pathname, search } = window.location;
        router.push(loginHref(pathname, search, next), { scroll: false });
      }}
    >
      {children}
    </button>
  );
}
