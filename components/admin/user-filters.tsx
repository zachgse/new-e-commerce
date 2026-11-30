import Link from "next/link";
import { RotateCcw, Search } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { USER_ROLES, USER_STATUSES } from "@/lib/domain/constants";
import type { AdminUserQuery } from "@/features/users/query";

/** Plain GET form so filters live in the URL (resets to page 1). */
export function AdminUserFilters({ query }: { query: AdminUserQuery }) {
  const hasFilters = Boolean(query.q || query.role || query.status || query.includeGuests);
  return (
    <form
      method="get"
      action="/admin/users"
      role="search"
      aria-label="Filter users"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto_auto] lg:items-end"
    >
      <Input
        name="q"
        type="search"
        label="Search"
        placeholder="Name or email"
        defaultValue={query.q ?? ""}
        maxLength={100}
      />
      <Select name="role" label="Role" defaultValue={query.role ?? ""}>
        <option value="">All roles</option>
        {USER_ROLES.map((r) => (
          <option key={r} value={r}>
            {r[0].toUpperCase() + r.slice(1)}
          </option>
        ))}
      </Select>
      <Select name="status" label="Status" defaultValue={query.status ?? ""}>
        <option value="">All statuses</option>
        {USER_STATUSES.map((s) => (
          <option key={s} value={s}>
            {s[0].toUpperCase() + s.slice(1)}
          </option>
        ))}
      </Select>
      <label className="flex h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="guests"
          value="1"
          defaultChecked={query.includeGuests}
          className="size-4 cursor-pointer accent-brand"
        />
        Include guests
      </label>
      <div className="flex gap-2">
        <Button type="submit" icon={<Search aria-hidden className="size-4" />}>
          Apply
        </Button>
        {hasFilters ? (
          <Link href="/admin/users" className={buttonClasses({ variant: "outline" })}>
            <RotateCcw aria-hidden className="size-4" />
            Clear
          </Link>
        ) : null}
      </div>
    </form>
  );
}
