"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { signupSchema } from "@/lib/auth/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";

export function SignupForm({ next }: { next: string }) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setFormError(null);
    const fd = new FormData(e.currentTarget);
    const parsed = signupSchema.safeParse({
      firstName: fd.get("firstName"),
      lastName: fd.get("lastName"),
      email: fd.get("email"),
      password: fd.get("password"),
      phone: fd.get("phone") ?? "",
    });
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setErrors(fe);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const { firstName, lastName, email, password, phone } = parsed.data;
      // If the visitor is an anonymous guest, the anonymous plugin moves the
      // guest's orders to the new account (onLinkAccount in lib/auth/server.ts).
      // role/status are never sent: the server forces customer/active.
      const { error } = await authClient.signUp.email({
        email,
        password,
        name: `${firstName} ${lastName}`.trim(),
        firstName,
        lastName,
        ...(phone ? { phone } : {}),
      });
      if (error) {
        if (error.code === "USER_ALREADY_EXISTS" || error.status === 422) {
          setErrors({ email: "An account with this email already exists." });
        } else {
          setFormError(error.message || "Could not create your account.");
        }
        return;
      }
      toast.success("Account created. Welcome to Pasabuy!");
      router.replace(next);
      router.refresh();
    } catch {
      setFormError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {formError ? (
        <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm text-danger">
          {formError}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input name="firstName" label="First name" autoComplete="given-name" required disabled={pending} error={errors.firstName} />
        <Input name="lastName" label="Last name" autoComplete="family-name" required disabled={pending} error={errors.lastName} />
      </div>
      <Input name="email" type="email" label="Email" autoComplete="email" required disabled={pending} error={errors.email} />
      <Input
        name="password"
        type="password"
        label="Password"
        autoComplete="new-password"
        required
        disabled={pending}
        error={errors.password}
        hint="At least 8 characters."
      />
      <Input name="phone" type="tel" label="Phone (optional)" autoComplete="tel" disabled={pending} error={errors.phone} />
      <Button type="submit" loading={pending} icon={<UserPlus aria-hidden className="size-4" />}>
        Create account
      </Button>
    </form>
  );
}
