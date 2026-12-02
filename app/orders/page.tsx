import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { LoginLink } from "@/components/auth/login-link";
import { LogIn, Search } from "lucide-react";
import { OrderList, OrderListSkeleton } from "@/components/orders/order-list";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { listOrdersForUser } from "@/features/orders/services/order-queries";
import { getCurrentUser } from "@/lib/auth/session";
import { db } from "@/lib/db/client";

export const metadata: Metadata = {
  title: "My orders",
  description: "Track your Pasabuy orders.",
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Orders({ searchParams }: { searchParams: SearchParams }) {
  const [user, sp] = await Promise.all([getCurrentUser(), searchParams]);

  if (!user || user.status !== "active") {
    return (
      <EmptyState
        title="Log in to see your orders"
        description="Log in to view your order history, or look up a guest order with its number and email."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <LoginLink next="/orders" className={buttonClasses()}>
              <LogIn aria-hidden className="size-4" />
              Log in
            </LoginLink>
            <Link href="/orders/lookup" className={buttonClasses({ variant: "outline" })}>
              <Search aria-hidden className="size-4" />
              Find an order
            </Link>
          </div>
        }
      />
    );
  }

  const rawPage = Array.isArray(sp.page) ? sp.page[0] : sp.page;
  const page = Math.max(1, Math.floor(Number(rawPage)) || 1);
  const result = await listOrdersForUser(db, user.id, page);

  return (
    <>
      <OrderList orders={result.items} />
      <Pagination
        className="mt-8"
        page={Math.min(result.page, result.totalPages)}
        totalPages={result.totalPages}
        hrefForPage={(p) => (p === 1 ? "/orders" : `/orders?page=${p}`)}
      />
      {user.isAnonymous ? (
        <p className="mt-8 text-sm text-ink-muted">
          You are checking out as a guest.{" "}
          <LoginLink next="/orders" className="cursor-pointer underline hover:text-brand">
            Sign in with Google or Facebook
          </LoginLink>{" "}
          to keep your orders on every device.
        </p>
      ) : null}
    </>
  );
}

export default function OrdersPage(props: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-8 sm:px-10">
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "My orders" }]} />
      <div className="mt-3 mb-6 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-bold">My orders</h1>
        <Link href="/orders/lookup" className="text-sm underline hover:text-brand">
          Find an order by number
        </Link>
      </div>
      <Suspense fallback={<OrderListSkeleton />}>
        <Orders searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
