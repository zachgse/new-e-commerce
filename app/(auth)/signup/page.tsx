import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AuthFormShell } from "@/components/auth/auth-form-shell";
import { SignupForm } from "@/components/auth/signup-form";
import { RedirectIfRegistered } from "@/components/auth/redirect-if-registered";
import { safeNextPath } from "@/lib/auth/redirect";

export const metadata: Metadata = { title: "Create account" };

async function Content({ searchParams }: { searchParams: PageProps<"/signup">["searchParams"] }) {
  const raw = (await searchParams).next;
  const next = safeNextPath(Array.isArray(raw) ? raw[0] : raw);
  const qs = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <>
      <RedirectIfRegistered to={next} />
      <AuthFormShell
        title="Create your account"
        subtitle="Track orders and check out faster."
        footer={
          <>
            Already have an account?{" "}
            <Link href={`/login${qs}`} className="font-medium text-brand underline">
              Log in
            </Link>
          </>
        }
      >
        <SignupForm next={next} />
      </AuthFormShell>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/signup">) {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-md px-4 py-16" aria-busy="true" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}
