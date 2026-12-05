import Link from "next/link";
import { RotateCcw, Search } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from "@/features/orders/labels";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/domain/constants";
import { cn } from "@/lib/utils/cn";
import { orderFiltersToSearch, type OrderFilters } from "./query";

/**
 * Status tabs (links) + a plain GET form. Filters live in the URL and work
 * without client JS; any change resets to page 1.
 */
export function AdminOrderFilters({
  filters,
  counts,
}: {
  filters: OrderFilters;
  /** Per-status counts for the tab labels (all orders, ignoring other filters). */
  counts?: Record<string, number>;
}) {
  const hasFilters = Boolean(
    filters.status || filters.paymentStatus || filters.q || filters.from || filters.to,
  );
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined;
  const tab = (active: boolean) =>
    cn(
      "inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm font-medium whitespace-nowrap transition-colors",
      active ? "border-brand bg-brand text-white" : "border-line text-black hover:bg-brand-50",
    );
  const base: Partial<OrderFilters> = { ...filters, status: undefined, page: 1 };
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label="Order status" className="-mx-1 overflow-x-auto px-1 pb-1">
        <ul className="flex gap-2">
          <li>
            <Link
              href={`/admin/orders${orderFiltersToSearch(base)}`}
              aria-current={!filters.status ? "page" : undefined}
              className={tab(!filters.status)}
            >
              All{total !== undefined ? <span className="tabular-nums opacity-80">({total})</span> : null}
            </Link>
          </li>
          {ORDER_STATUSES.map((s) => (
            <li key={s}>
              <Link
                href={`/admin/orders${orderFiltersToSearch(base, { status: s })}`}
                aria-current={filters.status === s ? "page" : undefined}
                className={tab(filters.status === s)}
              >
                {ORDER_STATUS_LABEL[s]}
                {counts ? <span className="tabular-nums opacity-80">({counts[s] ?? 0})</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <form
        method="get"
        action="/admin/orders"
        role="search"
        aria-label="Filter orders"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end"
      >
        {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
        <Input
          name="q"
          type="search"
          label="Search"
          placeholder="Order number, email or name"
          defaultValue={filters.q ?? ""}
          maxLength={100}
        />
        <Select name="paymentStatus" label="Payment" defaultValue={filters.paymentStatus ?? ""}>
          <option value="">Any payment status</option>
          {PAYMENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {PAYMENT_STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
        <Input name="from" type="date" label="From (Manila)" defaultValue={filters.from ?? ""} />
        <Input name="to" type="date" label="To (Manila)" defaultValue={filters.to ?? ""} />
        <div className="flex gap-2">
          <Button type="submit" icon={<Search aria-hidden className="size-4" />}>
            Apply
          </Button>
          {hasFilters ? (
            <Link href="/admin/orders" className={buttonClasses({ variant: "outline" })}>
              <RotateCcw aria-hidden className="size-4" />
              Clear
            </Link>
          ) : null}
        </div>
      </form>
    </div>
  );
}
