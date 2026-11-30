import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { LocalDate } from "@/components/ui/local-date";
import { GuestBadge, RoleBadge, UserStatusBadge } from "@/components/admin/status-badges";
import { UserControls } from "@/components/admin/user-controls";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { formatPHP } from "@/lib/utils/format";
import { getAdminUserDetail } from "@/features/users/service";

export const metadata: Metadata = { title: "User" };

const cap = (s: string) => s[0].toUpperCase() + s.slice(1).replace(/_/g, " ");

async function UserDetail({ params }: { params: PageProps<"/admin/users/[id]">["params"] }) {
  const { id } = await params;
  const admin = await requireAdminPage(`/admin/users/${id}`);
  const user = await getAdminUserDetail(admin, id);
  if (!user) notFound();

  const displayName = user.isAnonymous ? "Guest" : user.name;
  const fields: Array<[string, React.ReactNode]> = [
    ["Email", user.email],
    ["Phone", user.phone ?? "-"],
    ["First name", user.firstName || "-"],
    ["Last name", user.lastName || "-"],
    ["Joined", <LocalDate key="j" value={user.createdAt} withTime />],
    ["Orders", user.orderCount],
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{displayName}</h1>
        <RoleBadge role={user.role} />
        <UserStatusBadge status={user.status} />
        {user.isAnonymous ? <GuestBadge /> : null}
        {admin.id === user.id ? <Badge tone="info">You</Badge> : null}
      </div>

      <section aria-labelledby="profile-h" className="rounded-md border border-line p-4">
        <h2 id="profile-h" className="text-lg font-semibold">
          Profile
        </h2>
        <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs tracking-wide text-ink-muted uppercase">{label}</dt>
              <dd className="mt-0.5 text-sm break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <UserControls
        userId={user.id}
        name={displayName}
        role={user.role}
        status={user.status}
        isSelf={admin.id === user.id}
        isGuest={user.isAnonymous}
      />

      <section aria-labelledby="orders-h">
        <h2 id="orders-h" className="mb-3 text-lg font-semibold">
          Recent orders
        </h2>
        {user.recentOrders.length === 0 ? (
          <EmptyState title="No orders yet" description="This user has not placed any orders." className="py-8" />
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full min-w-160 border-collapse text-left text-sm">
              <caption className="sr-only">Recent orders</caption>
              <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-medium">Order</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Payment</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">Total</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Placed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {user.recentOrders.map((o) => (
                  <tr key={o.id}>
                    <td className="px-3 py-2.5">
                      <Link href={`/admin/orders/${o.id}`} className="font-medium hover:text-brand hover:underline">
                        {o.orderNumber}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone="neutral">{cap(o.status)}</Badge>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={o.paymentStatus === "paid" ? "success" : "neutral"}>{cap(o.paymentStatus)}</Badge>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatPHP(o.totalCents)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                      <LocalDate value={o.createdAt} withTime />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {user.orderCount > user.recentOrders.length ? (
          <p className="mt-2 text-xs text-ink-muted">
            Showing the latest {user.recentOrders.length} of {user.orderCount} orders.
          </p>
        ) : null}
      </section>
    </div>
  );
}

export default function AdminUserDetailPage(props: PageProps<"/admin/users/[id]">) {
  return (
    <div className="flex flex-col gap-5">
      <Link href="/admin/users" className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-brand">
        <ArrowLeft aria-hidden className="size-4" />
        Back to users
      </Link>
      <Suspense fallback={<Skeleton className="h-[30rem] w-full" />}>
        <UserDetail params={props.params} />
      </Suspense>
    </div>
  );
}
