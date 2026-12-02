"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LoginLink } from "@/components/auth/login-link";
import { LogIn } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { adminLoginSchema } from "@/lib/auth/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";

export function AdminLoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setFormError(null);
    const fd = new FormData(e.currentTarget);
    const parsed = adminLoginSchema.safeParse({
      email: fd.get("email"),
      password: fd.get("password"),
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
      const { error } = await authClient.signIn.email(parsed.data);
      if (error) {
        setFormError("Invalid email or password.");
        return;
      }
      toast.success("Signed in.");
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
      <Input
        name="email"
        type="email"
        label="Email"
        autoComplete="email"
        required
        disabled={pending}
        error={errors.email}
      />
      <Input
        name="password"
        type="password"
        label="Password"
        autoComplete="current-password"
        required
        disabled={pending}
        error={errors.password}
      />
      <Button type="submit" loading={pending} icon={<LogIn aria-hidden className="size-4" />}>
        Log in
      </Button>
      <LoginLink next={next} className="cursor-pointer text-center text-sm underline">
        Sign in with Google instead
      </LoginLink>
    </form>
  );
}
