"use client";

import { useState } from "react";
import { LogIn } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";

type Provider = "google" | "facebook";

const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "google", label: "Continue with Google" },
  { id: "facebook", label: "Continue with Facebook" },
];

/** OAuth is the only sign-in method (D3). `next` must already be a safe path. */
export function SocialSignIn({ next }: { next: string }) {
  const [pending, setPending] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function signIn(provider: Provider) {
    if (pending) return;
    setError(null);
    setPending(provider);
    try {
      const { error: err } = await authClient.signIn.social({
        provider,
        callbackURL: next,
        errorCallbackURL: `/login?next=${encodeURIComponent(next)}`,
      });
      if (err) {
        setError("We could not start sign-in. Please try again.");
        setPending(null);
      }
      // On success the browser is redirected to the provider.
    } catch {
      setError("We could not start sign-in. Please try again.");
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {PROVIDERS.map((p) => (
        <Button
          key={p.id}
          variant="primary"
          size="lg"
          icon={<LogIn aria-hidden className="size-4" />}
          loading={pending === p.id}
          disabled={pending !== null}
          onClick={() => signIn(p.id)}
        >
          {p.label}
        </Button>
      ))}
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-danger">
        {error}
      </p>
    </div>
  );
}
