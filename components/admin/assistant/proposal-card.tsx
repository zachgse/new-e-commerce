"use client";

import { Check, ExternalLink, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { assistantTone } from "@/components/ui/use-backdrop-tone";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cancelProposalAction, confirmProposalAction } from "@/features/admin-assistant/actions";
import {
  proposalPayloadSchema,
  type ConfirmRowResult,
  type ProposalCardRow,
  type ProposalPayload,
} from "@/features/admin-assistant/protocol";
import { toCents } from "@/lib/domain/money";
import { cn } from "@/lib/utils/cn";
import { formatPHP } from "@/lib/utils/format";

// The confirmation card for a server-stored proposal (D14, AI-08). It only
// holds a copy for display; the server re-checks owner, expiry and single use.

export type ProposalOutcome =
  | { status: "done"; results: ConfirmRowResult[] }
  | { status: "cancelled" }
  /** The server refused (expired, used elsewhere, ...). */
  | { status: "closed"; message: string };

export type ProposalCardData = ProposalPayload & { outcome?: ProposalOutcome };

const resultSchema = z.object({
  rowId: z.string().max(40),
  outcome: z.enum(["applied", "skipped", "excluded", "failed"]),
  message: z.string().max(500).optional(),
  entityId: z.string().max(60).optional(),
});
export const proposalCardSchema = proposalPayloadSchema.extend({
  outcome: z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("done"), results: z.array(resultSchema).max(50) }),
      z.object({ status: z.literal("cancelled") }),
      z.object({ status: z.literal("closed"), message: z.string().max(300) }),
    ])
    .optional(),
});

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  slug: "Slug",
  amount: "Price",
  stock: "Stock",
  status: "Status",
  paymentStatus: "Payment",
  category: "Category",
  description: "Description",
  reason: "Reason",
};
/** Ids that exist only so the server can apply the change. */
const HIDDEN_FIELDS = new Set(["categoryId"]);

function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (key === "amount" && typeof value === "string") {
    try {
      return formatPHP(toCents(value));
    } catch {
      return value;
    }
  }
  if (typeof value === "string") return value.length > 90 ? `${value.slice(0, 89)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function ChangeLine({ field, from, to, creating }: { field: string; from: unknown; to: unknown; creating: boolean }) {
  return (
    <li className="break-words">
      <span className="text-ink-muted">{FIELD_LABELS[field] ?? field}: </span>
      {!creating && (
        <>
          <span className="line-through decoration-black/40">{formatValue(field, from)}</span>
          <span aria-hidden> → </span>
          <span className="sr-only"> to </span>
        </>
      )}
      <span className="font-semibold">{formatValue(field, to)}</span>
    </li>
  );
}

function ResultBadge({ result }: { result: ConfirmRowResult }) {
  const tone =
    result.outcome === "applied"
      ? "border-green-700/40 text-green-800"
      : result.outcome === "failed"
        ? "border-danger/40 text-danger"
        : "border-line text-ink-muted";
  return (
    <span className={cn("inline-block rounded-full border bg-white px-2 py-0.5 text-[11px] font-semibold capitalize", tone)}>
      {result.outcome}
    </span>
  );
}

const UNKNOWN_RESULT =
  "The result is unknown: the connection or server failed. Check the products, orders or categories page to see whether it was applied. Retrying is safe, because the server never runs a proposal twice.";

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function countOutcomes(results: ConfirmRowResult[]): string {
  const n = (o: ConfirmRowResult["outcome"]) => results.filter((r) => r.outcome === o).length;
  const parts = [`${n("applied")} applied`];
  if (n("skipped")) parts.push(`${n("skipped")} skipped`);
  if (n("failed")) parts.push(`${n("failed")} failed`);
  if (n("excluded")) parts.push(`${n("excluded")} excluded`);
  return parts.join(", ");
}

export function ProposalCard({
  proposal,
  onChange,
  busy = false,
  onConfirmingChange,
}: {
  proposal: ProposalCardData;
  onChange: (next: ProposalCardData) => void;
  /** The assistant is mid-reply: hold the buttons so the stored chat isn't overwritten. */
  busy?: boolean;
  /** Reports a confirm request starting / ending so the panel can hold other actions. */
  onConfirmingChange?: (confirming: boolean) => void;
}) {
  const router = useRouter();
  const titleId = useId();
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  const open = proposal.outcome === undefined;
  const expiresMs = Date.parse(proposal.expiresAt);

  useEffect(() => {
    if (!open) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [open]);

  const expired = open && now !== null && now >= expiresMs;
  const selected = proposal.rows.length - excluded.size;
  const results = proposal.outcome?.status === "done" ? proposal.outcome.results : null;
  const resultFor = (rowId: string) => results?.find((r) => r.rowId === rowId);

  function toggle(rowId: string, checked: boolean) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }

  async function confirm() {
    if (pending || !open || expired) return;
    setPending(true);
    setError(null);
    onConfirmingChange?.(true);
    try {
      const res = await confirmProposalAction({ id: proposal.id, excludedRowIds: [...excluded] });
      if (res.ok) {
        onChange({ ...proposal, outcome: { status: "done", results: res.data.results } });
        router.refresh(); // the admin page behind the panel shows the new data
      } else if (res.code === "CONFLICT" && /already confirmed/i.test(res.error)) {
        onChange({
          ...proposal,
          outcome: { status: "closed", message: "Already confirmed: check the admin pages for the outcome." },
        });
      } else if (res.code === "CONFLICT" || res.code === "NOT_FOUND") {
        // Expired or cancelled: it can never run now.
        onChange({ ...proposal, outcome: { status: "closed", message: res.error } });
      } else if (res.code === "VALIDATION") {
        setError(res.error); // rejected before anything ran
      } else {
        setError(UNKNOWN_RESULT);
      }
    } catch {
      setError(UNKNOWN_RESULT);
    } finally {
      setPending(false);
      onConfirmingChange?.(false);
    }
  }

  async function cancel() {
    if (pending || !open) return;
    setPending(true);
    setError(null);
    try {
      const res = await cancelProposalAction({ id: proposal.id });
      if (res.ok) onChange({ ...proposal, outcome: { status: "cancelled" } });
      else if (res.code === "CONFLICT" || res.code === "NOT_FOUND") {
        onChange({ ...proposal, outcome: { status: "closed", message: res.error } });
      } else setError(res.error);
    } catch {
      setError("Couldn't reach the server. Try again.");
    } finally {
      setPending(false);
    }
  }

  const heading =
    proposal.outcome?.status === "done"
      ? "Confirmed"
      : proposal.outcome?.status === "cancelled"
        ? "Cancelled"
        : proposal.outcome?.status === "closed" && proposal.outcome.message.startsWith("Already confirmed")
          ? "Already confirmed"
          : proposal.outcome?.status === "closed" || expired
          ? "Expired or unavailable"
          : "Proposed change";

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2 rounded-md border border-brand-200 bg-white p-2 text-xs text-black">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="min-w-0 text-xs font-semibold">
          <span className="mr-1 rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold">{heading}</span>
          {proposal.summary}
        </h3>
        {open && !expired && now !== null && (
          <span className="shrink-0 tabular-nums text-ink-muted">Expires in {formatRemaining(expiresMs - now)}</span>
        )}
      </div>

      <Table containerClassName="max-h-64 overflow-y-auto" className="text-xs">
        <TableHeader className="sticky top-0">
          <TableRow>
            {open && (
              <TableHead scope="col" className="w-8 px-2 py-1.5">
                <span className="sr-only">Include</span>
              </TableHead>
            )}
            <TableHead scope="col" className="px-2 py-1.5">
              Item
            </TableHead>
            <TableHead scope="col" className="px-2 py-1.5">
              Change
            </TableHead>
            {results && (
              <TableHead scope="col" className="px-2 py-1.5">
                Result
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {proposal.rows.map((row: ProposalCardRow) => {
            const result = resultFor(row.rowId);
            const creating = row.entityId === null;
            const checked = !excluded.has(row.rowId);
            return (
              <TableRow key={row.rowId} className={cn(open && !checked && "opacity-50")}>
                {open && (
                  <TableCell className="px-2 py-1.5">
                    <Checkbox
                      checked={checked}
                      disabled={pending || expired}
                      onChange={(e) => toggle(row.rowId, e.target.checked)}
                      aria-label={`Include ${row.label}`}
                    />
                  </TableCell>
                )}
                <TableCell className="px-2 py-1.5 break-words">
                  <span className="font-semibold">{row.label}</span>
                  {row.meta?.customerName && (
                    <span className="block text-ink-muted">Customer: {row.meta.customerName}</span>
                  )}
                  {row.meta?.refundWarning && (
                    <span className="block text-danger">Already paid: refund separately.</span>
                  )}
                </TableCell>
                <TableCell className="px-2 py-1.5">
                  <ul className="flex flex-col gap-0.5">
                    {Object.entries(row.changes)
                      .filter(([key]) => !HIDDEN_FIELDS.has(key))
                      .map(([key, change]) => (
                        <ChangeLine key={key} field={key} from={change.from} to={change.to} creating={creating} />
                      ))}
                  </ul>
                </TableCell>
                {results && (
                  <TableCell className="px-2 py-1.5">
                    {result && (
                      <div className="flex flex-col items-start gap-1">
                        <ResultBadge result={result} />
                        {result.message && <span className="break-words text-ink-muted">{result.message}</span>}
                        {result.outcome === "applied" && result.entityId && row.entity === "product" && creating && (
                          <Link
                            href={`/admin/products?edit=${result.entityId}`}
                            className="inline-flex items-center gap-1 font-semibold text-brand underline"
                          >
                            <ExternalLink aria-hidden className="size-3" />
                            Open to add an image and activate
                          </Link>
                        )}
                      </div>
                    )}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {open && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void confirm()}
            loading={pending}
            className={assistantTone.solidButton}
            disabled={pending || busy || expired || now === null || selected === 0}
            icon={<Check aria-hidden className="size-4" />}
          >
            {proposal.rows.length > 1 ? `Confirm (${selected} of ${proposal.rows.length})` : "Confirm"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void cancel()}
            disabled={pending || busy}
            icon={<X aria-hidden className="size-4" />}
          >
            Cancel
          </Button>
          {expired && <span className="text-danger">This proposal expired. Ask the assistant again.</span>}
        </div>
      )}

      <div role="status" aria-live="polite" className="empty:hidden">
        {proposal.outcome?.status === "done" && (
          <p className="font-semibold">{countOutcomes(proposal.outcome.results)}.</p>
        )}
        {proposal.outcome?.status === "cancelled" && <p className="text-ink-muted">Cancelled. Nothing was changed.</p>}
        {proposal.outcome?.status === "closed" && <p className="text-danger">{proposal.outcome.message}</p>}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
