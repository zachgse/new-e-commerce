"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, LayoutDashboard, LogOut, Package, User } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { toast } from "@/components/ui/toaster";
import { clearAdminAssistantHistory } from "@/features/admin-assistant/history";

/**
 * Account dropdown for registered users. The Admin link is a UI convenience
 * only; /admin is protected by the server (proxy + layout + actions).
 */
export function AccountMenu({ name, isAdmin }: { name: string; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function logout() {
    if (pending) return;
    setPending(true);
    try {
      const { error } = await authClient.signOut();
      if (error) throw new Error(error.message);
      clearAdminAssistantHistory();
      setOpen(false);
      toast.success("You have been logged out.");
      router.replace("/");
      router.refresh();
    } catch {
      toast.error("Could not log out. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const item =
    "flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-black hover:bg-brand-50 focus-visible:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md bg-brand px-3 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
      >
        <User aria-hidden className="size-4" />
        <span className="hidden max-w-32 truncate sm:inline">{name}</span>
        <span className="sr-only sm:hidden">Account: {name}</span>
        <ChevronDown aria-hidden className="size-4" />
      </button>
      {open ? (
        <div
          id={menuId}
          className="absolute right-0 z-50 mt-2 w-52 rounded-md border border-line bg-white p-1 shadow-lg"
        >
          <p className="truncate px-3 py-2 text-xs text-ink-muted">Signed in as {name}</p>
          {!isAdmin ? (
            <Link href="/orders" className={item} onClick={() => setOpen(false)}>
              <Package aria-hidden className="size-4" />
              My orders
            </Link>
          ) : null}
          {isAdmin ? (
            <Link href="/admin" className={item} onClick={() => setOpen(false)}>
              <LayoutDashboard aria-hidden className="size-4" />
              Admin
            </Link>
          ) : null}
          <button type="button" className={item} onClick={logout} disabled={pending}>
            <LogOut aria-hidden className="size-4" />
            {pending ? "Logging out..." : "Logout"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
