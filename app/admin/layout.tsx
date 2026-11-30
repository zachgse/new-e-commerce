import { Suspense } from "react";
import type { Metadata } from "next";
import { AdminShell, AdminShellSkeleton } from "@/components/admin/admin-shell";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Admin · Pasabuy" },
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  // The shell reads the session (request-time data), so it sits in Suspense.
  // Children render only after the admin check passes.
  return (
    <Suspense fallback={<AdminShellSkeleton />}>
      <AdminShell>{children}</AdminShell>
    </Suspense>
  );
}
