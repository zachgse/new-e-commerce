"use client";

import { Eraser, Send, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { assistantTone, useBackdropTone } from "@/components/ui/use-backdrop-tone";
import { cn } from "@/lib/utils/cn";
import { MAX_MODEL_TEXT_LENGTH, MAX_TEXT_LENGTH } from "@/features/assistant/schemas";
import {
  ADMIN_ASSISTANT_CLEARED_EVENT,
  ADMIN_ASSISTANT_STORAGE_KEY,
} from "@/features/admin-assistant/history";
import {
  MAX_ADMIN_PATH_LENGTH,
  assistantEventSchema,
  assistantTableSchema,
  type AssistantTable,
} from "@/features/admin-assistant/protocol";
import { AssistantTableView } from "./assistant-table";
import { ProposalCard, proposalCardSchema, type ProposalCardData } from "./proposal-card";

// Separate from the storefront widget's "pasabuy-assistant" key.
const STORAGE_KEY = ADMIN_ASSISTANT_STORAGE_KEY;
const PANEL_ID = "admin-assistant-panel";
const MAX_TABLES_PER_MESSAGE = 10;
const MAX_PROPOSALS_PER_MESSAGE = 5;
const MAX_NOTE_LENGTH = 600;
const SUGGESTIONS = [
  "Sales this week",
  "Top products in the last 30 days",
  "Which products are low on stock?",
  "Orders by status this month",
  "Which orders are still pending?",
];

type ChatMessage = {
  role: "user" | "model";
  text: string;
  tables: AssistantTable[];
  proposals: ProposalCardData[];
};

const storedMessageSchema = z.object({
  role: z.enum(["user", "model"]),
  text: z.string().max(MAX_MODEL_TEXT_LENGTH),
  tables: z.array(assistantTableSchema).max(MAX_TABLES_PER_MESSAGE).default([]),
  proposals: z.array(proposalCardSchema).max(MAX_PROPOSALS_PER_MESSAGE).default([]),
});

function errorMessageFor(status: number): string {
  if (status === 401 || status === 403) return "Your admin session has expired. Reload the page and sign in again.";
  if (status === 429) return "You're sending messages too quickly. Please wait a moment.";
  if (status === 503) return "The assistant isn't available right now.";
  return "Something went wrong. Please try again.";
}

/** One line telling the model what became of a proposal, so follow-ups have context. */
function proposalNote(p: ProposalCardData): string {
  const o = p.outcome;
  let state: string;
  if (!o) {
    state = Date.parse(p.expiresAt) <= Date.now() ? "expired, nothing was changed" : "waiting for the admin to confirm, nothing has changed yet";
  } else if (o.status === "cancelled") {
    state = "cancelled by the admin, nothing was changed";
  } else if (o.status === "closed") {
    state = `could not be confirmed: ${o.message}`;
  } else {
    const n = (k: string) => o.results.filter((r) => r.outcome === k).length;
    const problems = o.results
      .filter((r) => r.outcome === "skipped" || r.outcome === "failed")
      .slice(0, 5)
      .map((r) => {
        const label = p.rows.find((row) => row.rowId === r.rowId)?.label ?? r.rowId;
        return `${label}: ${r.outcome}${r.message ? ` (${r.message})` : ""}`;
      });
    state = `confirmed by the admin: ${n("applied")} applied, ${n("skipped")} skipped, ${n("failed")} failed, ${n("excluded")} excluded${problems.length ? `. ${problems.join("; ")}` : ""}`;
  }
  return `[Proposal "${p.summary}": ${state}]`;
}

/**
 * Only role + text go to the server; tables (which may hold contact emails) stay in the browser.
 * A reply that carried proposals also gets a note per proposal with its summary and outcome.
 */
function toRequestMessages(history: ChatMessage[]) {
  return history
    .map((m) => {
      const base = m.text.trim().slice(0, MAX_MODEL_TEXT_LENGTH);
      // Notes are the first thing cut: newest kept, each capped, total within what the text leaves.
      let room = Math.max(0, MAX_MODEL_TEXT_LENGTH - base.length - 2);
      const kept: string[] = [];
      for (const note of m.proposals.map(proposalNote).reverse()) {
        const cut = note.slice(0, MAX_NOTE_LENGTH);
        if (cut.length + 1 > room) break;
        kept.unshift(cut);
        room -= cut.length + 1;
      }
      return { role: m.role, text: [base, kept.join("\n")].filter(Boolean).join("\n\n").trim() };
    })
    .filter((m) => m.text.length > 0);
}

export function AdminAssistant() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  // A proposal confirm is in flight: hold new messages so the chat state isn't raced.
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const tone = useBackdropTone(toggleRef, { ignoreSelector: `#${PANEL_ID}`, recheckKey: open });
  const abortRef = useRef<AbortController | null>(null);

  // Hydrate after mount so server and first client render match.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid: ChatMessage[] = [];
          for (const item of parsed) {
            const r = storedMessageSchema.safeParse(item);
            if (r.success) valid.push(r.data);
          }
          // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from sessionStorage after mount
          setMessages(valid);
        } else {
          sessionStorage.removeItem(STORAGE_KEY);
        }
      }
    } catch {
      // ignore corrupted storage
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || streaming) return;
    try {
      // An empty chat is stored as nothing (also after sign-out clears it).
      if (messages.length === 0) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // storage unavailable or full
    }
  }, [messages, hydrated, streaming]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open, error, streaming]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Sign-out clears the stored history: drop the in-memory chat too, so it isn't written back.
  useEffect(() => {
    const onCleared = () => {
      abortRef.current?.abort();
      abortRef.current = null;
      setMessages([]);
      setError(null);
      setAnnouncement("");
      setStreaming(false);
    };
    window.addEventListener(ADMIN_ASSISTANT_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(ADMIN_ASSISTANT_CLEARED_EVENT, onCleared);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  const request = useCallback(async (history: ChatMessage[]) => {
    setStreaming(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setAnnouncement("");
    try {
      const path = (window.location.pathname + window.location.search).slice(0, MAX_ADMIN_PATH_LENGTH);
      const res = await fetch("/api/admin/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: toRequestMessages(history), path }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const msg = errorMessageFor(res.status);
        setError(msg);
        setAnnouncement(msg);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let reply = "";
      const tables: AssistantTable[] = [];
      const proposals: ProposalCardData[] = [];
      let buffer = "";
      const publish = () =>
        // Keep the current messages (card outcomes may have changed since `history` was taken).
        setMessages((prev) =>
          prev.length < history.length
            ? prev
            : [...prev.slice(0, history.length), { role: "model", text: reply, tables: [...tables], proposals: [...proposals] }],
        );
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        let data: unknown;
        try {
          data = JSON.parse(line);
        } catch {
          return;
        }
        const event = assistantEventSchema.safeParse(data);
        if (!event.success) return;
        if (event.data.type === "text") {
          // Cap so the stored history always passes the request schema.
          reply = (reply + event.data.text).slice(0, MAX_MODEL_TEXT_LENGTH);
        } else if (event.data.type === "table") {
          if (tables.length < MAX_TABLES_PER_MESSAGE) {
            const { type: _type, ...table } = event.data;
            void _type;
            tables.push(table);
          }
        } else if (proposals.length < MAX_PROPOSALS_PER_MESSAGE) {
          const { type: _type, ...proposal } = event.data;
          void _type;
          proposals.push(proposal);
        }
        publish();
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
      handleLine(buffer);
      if (!reply.trim() && tables.length === 0 && proposals.length === 0) {
        const msg = "The assistant returned an empty reply. Please try again.";
        setError(msg);
        setAnnouncement(msg);
      } else {
        setAnnouncement(
          `Assistant replied: ${reply || `${tables.length} table(s), ${proposals.length} proposal(s) awaiting confirmation`}`,
        );
      }
    } catch (err) {
      if ((err as { name?: string }).name !== "AbortError") {
        const msg = "Couldn't reach the assistant. Check your connection and try again.";
        setError(msg);
        setAnnouncement(msg);
      }
    } finally {
      // A stale request (e.g. after Clear chat) must not touch the current one's state.
      if (abortRef.current === controller) {
        abortRef.current = null;
        setStreaming(false);
      }
    }
  }, []);

  function send(text: string) {
    const trimmed = text.trim().slice(0, MAX_TEXT_LENGTH);
    if (!trimmed || streaming || confirming) return;
    const history: ChatMessage[] = [...messages, { role: "user", text: trimmed, tables: [], proposals: [] }];
    setMessages(history);
    setInput("");
    void request(history);
  }

  /** Replace one proposal card (confirm / cancel result) in the stored chat. */
  function updateProposal(messageIndex: number, next: ProposalCardData) {
    setMessages((prev) =>
      prev.map((m, i) =>
        i === messageIndex ? { ...m, proposals: m.proposals.map((p) => (p.id === next.id ? next : p)) } : m,
      ),
    );
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(input);
    }
  }

  function clearChat() {
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setError(null);
    setAnnouncement("");
    setStreaming(false);
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  const last = messages[messages.length - 1];
  const waiting = streaming && last?.role === "user";
  const canRetry = !!error && !streaming && last?.role === "user";

  return (
    <>
      {open && (
        <section
          ref={panelRef}
          id={PANEL_ID}
          role="dialog"
          aria-label="Admin assistant"
          data-tone={tone}
          className={cn(
            assistantTone.panelRoot,
            "fixed inset-x-3 bottom-20 z-40 flex h-[min(36rem,calc(100dvh-7rem))] flex-col overflow-hidden rounded-lg border border-line bg-white shadow-xl sm:inset-x-auto sm:right-5 sm:w-[34rem]",
          )}
        >
          <header className={cn(assistantTone.header, "flex items-center justify-between gap-2 px-4 py-3")}>
            <h2 className="text-sm font-semibold">Admin assistant</h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={clearChat}
                disabled={messages.length === 0 && !error}
                className={cn(assistantTone.headerButton, "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50")}
              >
                <Eraser aria-hidden className="size-3.5" />
                Clear chat
              </button>
              <button
                type="button"
                onClick={close}
                aria-label="Close assistant"
                className={cn(assistantTone.headerButton, "inline-flex size-7 cursor-pointer items-center justify-center rounded-md")}
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
          </header>

          <div ref={listRef} aria-busy={streaming} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
            <div aria-live="polite" className="sr-only">
              {announcement}
            </div>
            {messages.length === 0 && !error && (
              <div className="flex flex-col gap-3 text-sm">
                <p className="rounded-lg border border-line bg-brand-50 px-3 py-2 text-black">
                  Ask about sales, top products, low stock, orders or the catalog. Dates use Manila time. I can
                  also propose changes to categories, products and orders; nothing changes until you press
                  Confirm on the card.
                </p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => send(s)}
                      className="cursor-pointer rounded-full border border-brand-200 px-3 py-1 text-xs text-brand hover:bg-brand-50"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m, i) => (
              <div
                key={i}
                className={cn(
                  "flex flex-col gap-2 rounded-lg px-3 py-2 text-sm",
                  m.role === "user"
                    ? `max-w-[85%] self-end ${assistantTone.userBubble}`
                    : "w-full self-start border border-line bg-brand-50 text-black",
                )}
              >
                {m.tables.map((t) => (
                  <AssistantTableView key={t.id} table={t} />
                ))}
                {m.proposals.map((p) => (
                  <ProposalCard key={p.id} proposal={p} busy={streaming} onConfirmingChange={setConfirming} onChange={(next) => updateProposal(i, next)} />
                ))}
                {m.text && <span className="break-words whitespace-pre-wrap">{m.text}</span>}
              </div>
            ))}

            {waiting && (
              <div className="self-start rounded-lg border border-line bg-brand-50 px-3 py-2 text-brand">
                <Spinner label="Assistant is working" />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-white px-3 py-2 text-sm text-danger"
              >
                <p>{error}</p>
                {canRetry && (
                  <Button size="sm" variant="outline" onClick={() => void request(messages)}>
                    Retry
                  </Button>
                )}
              </div>
            )}
          </div>

          <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-line p-3">
            <label htmlFor="admin-assistant-input" className="sr-only">
              Message the admin assistant
            </label>
            <textarea
              id="admin-assistant-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={streaming || confirming}
              rows={1}
              maxLength={MAX_TEXT_LENGTH}
              placeholder="Ask about sales, stock or orders, or request a change"
              className="max-h-28 min-h-10 flex-1 resize-none rounded-md border border-line px-3 py-2 text-sm text-black placeholder:text-black/50 disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Button
              type="submit"
              size="icon"
              aria-label="Send message"
              disabled={streaming || confirming || !input.trim()}
              className={assistantTone.solidButton}
              icon={<Send aria-hidden className="size-4" />}
            />
          </form>
        </section>
      )}

      <button
        ref={toggleRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? "Close admin assistant" : "Open admin assistant"}
        aria-expanded={open}
        aria-controls={PANEL_ID}
        data-tone={tone}
        className={assistantTone.toggle}
      >
        {open ? <X aria-hidden className="size-6" /> : <Sparkles aria-hidden className="size-6" />}
      </button>
    </>
  );
}
