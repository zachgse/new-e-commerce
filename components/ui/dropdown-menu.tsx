"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils/cn";

const GAP = 4;
const MARGIN = 8;

const itemClasses =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-ink hover:bg-brand-50 focus-visible:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50";

const CloseContext = createContext<() => void>(() => {});

/**
 * Icon-only trigger + menu. The menu is portaled to document.body and placed
 * with `position: fixed`, so scrolling/overflow containers (e.g. tables) never
 * clip it. It is right-aligned to the trigger, flips upward when there is not
 * enough room below, and closes on scroll or resize.
 */
export function DropdownMenu({
  label,
  icon,
  loading = false,
  disabled = false,
  children,
}: {
  /** Accessible name of the trigger button. */
  label: string;
  icon: ReactNode;
  loading?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback(() => setOpen(false), []);

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  // Position (imperatively, before paint) and focus the first item.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const t = trigger.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = menu;
    const spaceBelow = window.innerHeight - t.bottom - GAP - MARGIN;
    const spaceAbove = t.top - GAP - MARGIN;
    const flip = h > spaceBelow && spaceAbove > spaceBelow;
    const top = flip ? Math.max(MARGIN, t.top - GAP - h) : t.bottom + GAP;
    const left = Math.min(
      Math.max(MARGIN, t.right - w),
      Math.max(MARGIN, window.innerWidth - w - MARGIN),
    );
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    menu.style.visibility = "visible";
    const first = menu.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)');
    (first ?? menu).focus();
  }, [open]);

  // Outside click, scroll, resize.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onScroll(e: Event) {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    }
    function onResize() {
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
    );
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    switch (e.key) {
      case "ArrowDown":
        next = items[(index + 1) % items.length];
        break;
      case "ArrowUp":
        next = items[(index - 1 + items.length) % items.length];
        break;
      case "Home":
        next = items[0];
        break;
      case "End":
        next = items[items.length - 1];
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        closeAndRestoreFocus();
        return;
      case "Tab":
        // Let the default Tab proceed from the trigger.
        closeAndRestoreFocus();
        return;
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={buttonClasses({ variant: "outline", size: "sm", className: "w-8 px-0!" })}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {loading ? <Spinner label="Loading" /> : icon}
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={label}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
              style={{ position: "fixed", top: 0, left: 0, visibility: "hidden" }}
              className="z-50 min-w-40 rounded-md border border-line bg-white p-1 shadow-lg focus:outline-none"
            >
              <CloseContext.Provider value={close}>{children}</CloseContext.Provider>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export function DropdownMenuItem({
  icon,
  destructive = false,
  onSelect,
  className,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  icon?: ReactNode;
  destructive?: boolean;
  onSelect: () => void;
}) {
  const close = useContext(CloseContext);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={cn(itemClasses, destructive && "text-danger hover:bg-red-50 focus-visible:bg-red-50", className)}
      onClick={() => {
        close();
        onSelect();
      }}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

export function DropdownMenuLink({
  href,
  icon,
  children,
}: {
  href: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const close = useContext(CloseContext);
  return (
    <Link href={href} role="menuitem" tabIndex={-1} className={itemClasses} onClick={close}>
      {icon}
      {children}
    </Link>
  );
}
