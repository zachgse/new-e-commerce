"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Menu, Package, ShoppingBag, Users, X } from "lucide-react";
import { cn } from "@/lib/utils/cn";

const ITEMS = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/admin/products", label: "Products", icon: Package, exact: false },
  { href: "/admin/orders", label: "Orders", icon: ShoppingBag, exact: false },
  { href: "/admin/users", label: "Users", icon: Users, exact: false },
] as const;

/**
 * Sidebar navigation. Always visible from the lg breakpoint; below it the
 * links collapse behind a toggle button (Esc closes it).
 */
export function AdminNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <nav aria-label="Admin" className="lg:w-56 lg:shrink-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-full cursor-pointer items-center justify-between rounded-md border border-line px-3 text-sm font-medium lg:hidden"
      >
        <span className="inline-flex items-center gap-2">
          {open ? <X aria-hidden className="size-4" /> : <Menu aria-hidden className="size-4" />}
          Admin menu
        </span>
      </button>
      <ul
        id={menuId}
        className={cn(
          "mt-2 flex-col gap-1 lg:mt-0 lg:flex lg:sticky lg:top-[calc(var(--header-h)+1.5rem)]",
          open ? "flex" : "hidden",
        )}
      >
        {ITEMS.map(({ href, label, icon: Icon, exact }) => {
          const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                onClick={() => setOpen(false)}
                className={cn(
                  "flex h-10 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors",
                  active ? "bg-brand text-white" : "text-black hover:bg-brand-50",
                )}
              >
                <Icon aria-hidden className="size-4" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
