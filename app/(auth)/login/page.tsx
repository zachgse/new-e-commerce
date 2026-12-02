import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFormShell } from "@/components/auth/auth-form-shell";
import { RedirectIfRegistered } from "@/components/auth/redirect-if-registered";
import { SocialSignIn } from "@/components/auth/social-sign-in";
import { safeNextPath } from "@/lib/auth/redirect";

export const metadata: Metadata = { title: "Sign in" };

/** Maps Better Auth's ?error= codes on the OAuth error redirect to copy. */
function errorMessage(code: string | undefined): string | null {
  if (!code) return null;
  switch (code.toLowerCase()) {
    case "account_deactivated":
      return "This account has been deactivated.";
    case "account_not_linked":
      return "An account with this email already exists. Sign in with Google instead.";
    case "email_not_found":
    case "email_required":
      return "Your Facebook account doesn't share an email. Use Google, or continue as a guest at checkout.";
    default:
      return "We could not sign you in. Please try again.";
  }
}

async function Content({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const sp = await searchParams;
  const raw = sp.next;
  const next = safeNextPath(Array.isArray(raw) ? raw[0] : raw);
  const rawError = Array.isArray(sp.error) ? sp.error[0] : sp.error;
  const message = errorMessage(rawError);
  return (
    <>
      <RedirectIfRegistered to={next} />
      <AuthFormShell
        title="Sign in"
        subtitle="Sign in with Google or Facebook to see your orders."
        footer="No account needed to shop — you can check out as a guest."
      >
        {message ? (
          <p
            role="alert"
            className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger"
          >
            {message}
          </p>
        ) : null}
        <SocialSignIn next={next} />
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
