"use client";

import { Eraser, MessageCircle, Send, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { assistantTone, useBackdropTone } from "@/components/ui/use-backdrop-tone";
import { cn } from "@/lib/utils/cn";
import {
  MAX_MODEL_TEXT_LENGTH,
  assistantMessageSchema,
  type AssistantMessage,
} from "@/features/assistant/schemas";
import { MessageText } from "./message-text";

const STORAGE_KEY = "pasabuy-assistant";
const PANEL_ID = "assistant-panel";
const MAX_LEN = 2000;
const SUGGESTIONS = [
  "Help me find a product",
  "How does checkout work?",
  "How do I track my order?",
];

function errorMessageFor(status: number): string {
  if (status === 429) return "You're sending messages too quickly. Please wait a moment.";
  if (status === 503) return "The assistant isn't available right now.";
  return "Something went wrong. Please try again.";
}

/** Hidden in the admin area, where the admin assistant occupies the same spot. */
export function AssistantWidget() {
  const pathname = usePathname();
  if (pathname === "/admin" || pathname?.startsWith("/admin/")) return null;
  return <AssistantWidgetPanel />;
}

function AssistantWidgetPanel() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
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
          const valid: AssistantMessage[] = [];
          for (const item of parsed) {
            const r = assistantMessageSchema.safeParse(item);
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
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // storage unavailable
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

  // Close on a click/tap outside the panel. The toggle button handles its own clicks.
  // Focus stays where the user clicked instead of jumping back to the toggle.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const request = useCallback(async (history: AssistantMessage[]) => {
    setStreaming(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setAnnouncement("");
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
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
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Cap so the stored history always passes the request schema.
        reply = (reply + decoder.decode(value, { stream: true })).slice(0, MAX_MODEL_TEXT_LENGTH);
        setMessages([...history, { role: "model", text: reply }]);
      }
      if (!reply.trim()) {
        const msg = "The assistant returned an empty reply. Please try again.";
        setError(msg);
        setAnnouncement(msg);
      } else {
        setAnnouncement(`Assistant replied: ${reply}`);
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
    const trimmed = text.trim().slice(0, MAX_LEN);
    if (!trimmed || streaming) return;
    const history: AssistantMessage[] = [...messages, { role: "user", text: trimmed }];
    setMessages(history);
    setInput("");
    void request(history);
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
  // Retry applies when the last message is the user's (no reply was produced).
  const canRetry = !!error && !streaming && last?.role === "user";

  return (
    <>
      {open && (
        <section
          ref={panelRef}
          id={PANEL_ID}
          role="dialog"
          aria-label="Pasabuy Assistant"
          data-tone={tone}
          className={cn(
            assistantTone.panelRoot,
            "fixed inset-x-3 bottom-20 z-40 flex h-[min(32rem,calc(100dvh-7rem))] flex-col overflow-hidden rounded-lg border border-brand-200 bg-white shadow-xl sm:inset-x-auto sm:right-5 sm:w-88",
          )}
        >
          <header className={cn(assistantTone.header, "flex items-center justify-between gap-2 px-4 py-3")}>
            <h2 className="text-sm font-semibold">Pasabuy Assistant</h2>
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

          <div
            ref={listRef}
            aria-busy={streaming}
            className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
          >
            <div aria-live="polite" className="sr-only">
              {announcement}
            </div>
            {messages.length === 0 && !error && (
              <div className="flex flex-col gap-3 text-sm">
                <p className="rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-black">
                  Hi! I can help you find products and answer questions about checkout and
                  orders. What are you looking for?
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
                  "max-w-[85%] rounded-lg px-3 py-2 text-sm",
                  m.role === "user"
                    ? `self-end ${assistantTone.userBubble}`
                    : "self-start border border-brand-200 bg-brand-50 text-black",
                )}
              >
                <MessageText text={m.text} />
              </div>
            ))}

            {waiting && (
              <div className="self-start rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-brand">
                <Spinner label="Assistant is typing" />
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

          <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-brand-100 p-3">
            <label htmlFor="assistant-input" className="sr-only">
              Message the assistant
            </label>
            <textarea
              id="assistant-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={streaming}
              rows={1}
              maxLength={MAX_LEN}
              placeholder="Ask about products or orders"
              className="max-h-28 min-h-10 flex-1 resize-none rounded-md border border-brand-200 px-3 py-2 text-sm text-black placeholder:text-black/50 disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Button
              type="submit"
              size="icon"
              aria-label="Send message"
              disabled={streaming || !input.trim()}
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
        aria-label={open ? "Close assistant" : "Open assistant"}
        aria-expanded={open}
        aria-controls={PANEL_ID}
        data-tone={tone}
        className={assistantTone.toggle}
      >
        {open ? <X aria-hidden className="size-6" /> : <MessageCircle aria-hidden className="size-6" />}
      </button>
    </>
  );
}
