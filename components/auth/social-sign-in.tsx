"use client";

import { useState, type ComponentType } from "react";
import { authClient } from "@/lib/auth/client";
import { FacebookIcon, GoogleIcon } from "@/components/auth/social-icons";

export type Provider = "google" | "facebook";

export const PROVIDERS: { id: Provider; name: string; Icon: ComponentType<{ className?: string }> }[] = [
  { id: "google", name: "Google", Icon: GoogleIcon },
  { id: "facebook", name: "Facebook", Icon: FacebookIcon },
];

/**
 * Starts the OAuth redirect (D3: OAuth is the only customer sign-in).
 * `callbackURL` and `errorCallbackURL` must already be safe same-origin paths;
 * Better Auth appends `error=<code>` to `errorCallbackURL` on failure.
 */
export function useSocialSignIn(callbackURL: string, errorCallbackURL: string) {
  const [pending, setPending] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function signIn(provider: Provider) {
    if (pending) return;
    setError(null);
    setPending(provider);
    try {
      const { error: err } = await authClient.signIn.social({ provider, callbackURL, errorCallbackURL });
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

  return { pending, error, signIn };
}
