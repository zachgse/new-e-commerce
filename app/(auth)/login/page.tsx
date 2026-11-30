import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AuthFormShell } from "@/components/auth/auth-form-shell";
import { LoginForm } from "@/components/auth/login-form";
import { RedirectIfRegistered } from "@/components/auth/redirect-if-registered";
import { safeNextPath } from "@/lib/auth/redirect";

export const metadata: Metadata = { title: "Log in" };

async function Content({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const raw = (await searchParams).next;
  const next = safeNextPath(Array.isArray(raw) ? raw[0] : raw);
  const qs = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <>
      <RedirectIfRegistered to={next} />
      <AuthFormShell
        title="Log in"
        subtitle="Welcome back. Log in to see your orders."
        footer={
          <>
            New to Pasabuy?{" "}
            <Link href={`/signup${qs}`} className="font-medium text-brand underline">
              Create an account
            </Link>
          </>
        }
      >
        <LoginForm next={next} />
      </AuthFormShell>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/login">) {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-md px-4 py-16" aria-busy="true" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}
