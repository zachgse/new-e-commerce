import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminLoginForm } from "@/components/auth/admin-login-form";
import { AuthFormShell } from "@/components/auth/auth-form-shell";
import { RedirectIfRegistered } from "@/components/auth/redirect-if-registered";
import { safeNextPath } from "@/lib/auth/redirect";

export const metadata: Metadata = { title: "Admin sign in", robots: { index: false } };

async function Content({ searchParams }: { searchParams: PageProps<"/admin-login">["searchParams"] }) {
  const sp = await searchParams;
  const raw = sp.next;
  const next = safeNextPath(Array.isArray(raw) ? raw[0] : raw, "/admin");
  return (
    <>
      {/* Signed-in users go to the target; non-admins get the admin 404 there. */}
      <RedirectIfRegistered to={next} />
      <AuthFormShell title="Admin sign in" subtitle="For store administrators only.">
        <AdminLoginForm next={next} />
      </AuthFormShell>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/admin-login">) {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-md px-4 py-16" aria-busy="true" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}
