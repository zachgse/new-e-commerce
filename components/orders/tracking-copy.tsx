"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

/** Monospace tracking number with a copy-to-clipboard button. */
export function TrackingCopy({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard unavailable (insecure context / denied): the number stays selectable.
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-sm font-semibold break-all select-all">{value}</span>
      <button
        type="button"
        onClick={copy}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-brand hover:bg-brand-50"
        aria-label={copied ? "Tracking number copied" : "Copy tracking number"}
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}
