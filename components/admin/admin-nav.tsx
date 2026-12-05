"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Menu, Package, ScrollText, ShoppingBag, Tags, Users } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { Drawer } from "@/components/ui/drawer";

const ITEMS = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/admin/products", label: "Products", icon: Package, exact: false },
  { href: "/admin/categories", label: "Categories", icon: Tags, exact: false },
  { href: "/admin/orders", label: "Orders", icon: ShoppingBag, exact: false },
  { href: "/admin/users", label: "Users", icon: Users, exact: false },
  { href: "/admin/audit-log", label: "Audit log", icon: ScrollText, exact: false },
] as const;

/** Shared link list (with active-state logic) used by the sidebar and the drawer. */
function NavLinks({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const pathname = usePathname();
  return (
    <ul className={cn("flex flex-col gap-1", className)}>
      {ITEMS.map(({ href, label, icon: Icon, exact }) => {
        const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate}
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
  );
}

/** Desktop sidebar (lg and up). Hidden below lg, where AdminNavToggle is used. */
export function AdminNav() {
  return (
    <nav aria-label="Admin" className="hidden lg:block lg:w-56 lg:shrink-0">
      <NavLinks className="lg:sticky lg:top-[calc(var(--header-h)+1.5rem)]" />
    </nav>
  );
}

/**
 * Icon-only menu button for screens below lg. Opens the same links in a
 * left-side slide-in drawer; closes on link click, Esc, backdrop, or when the
 * viewport grows to lg.
 */
export function AdminNavToggle() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia("(min-width: 64rem)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setOpen(false);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return (
    <div className="lg:hidden">
      <button
        type="button"
        aria-label="Open admin menu"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex size-10 cursor-pointer items-center justify-center rounded-md hover:bg-brand-50"
      >
        <Menu aria-hidden className="size-5" />
      </button>
      <Drawer side="left" open={open} onClose={() => setOpen(false)} title="Admin menu">
        <nav aria-label="Admin" className="p-3">
          <NavLinks onNavigate={() => setOpen(false)} />
        </nav>
      </Drawer>
    </div>
  );
}
