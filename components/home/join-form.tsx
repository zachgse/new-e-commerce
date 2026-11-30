"use client";

import { useId, useState, type FormEvent } from "react";
import { Mail } from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";

// Newsletter persistence is deferred (decisions.md): validate and toast only.
const emailSchema = z.string().trim().max(254).pipe(z.email("Enter a valid email address."));

export function JoinForm() {
  const id = useId();
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState(false);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const value = new FormData(form).get("email");
    const parsed = emailSchema.safeParse(typeof value === "string" ? value : "");
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a valid email address.");
      setDone(false);
      return;
    }
    setError(undefined);
    setDone(true);
    form.reset();
    toast.success("Thanks for joining! We will keep you posted.");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mx-auto flex w-full max-w-lg flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <label htmlFor={id} className="sr-only">
            Email address
          </label>
          <input
            id={id}
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            className="h-12 w-full rounded-md border border-line bg-white px-3 text-sm text-black placeholder:text-ink-muted focus-visible:border-brand aria-invalid:border-danger"
          />
        </div>
        <Button type="submit" size="lg" icon={<Mail aria-hidden className="size-4" />}>
          Join
        </Button>
      </div>
      <p id={`${id}-error`} role="alert" className="min-h-5 text-left text-sm text-danger">
        {error}
      </p>
      {done ? (
        <p role="status" className="text-sm text-success">
          You are on the list.
        </p>
      ) : null}
    </form>
  );
}
