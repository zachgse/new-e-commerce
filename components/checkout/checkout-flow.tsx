"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { LoginLink } from "@/components/auth/login-link";
import { ArrowLeft, ArrowRight, Pencil, ShoppingBag, Truck } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toaster";
import { placeOrderAction, quoteCartAction } from "@/features/orders/actions";
import { PAYMENT_METHOD_LABEL } from "@/features/orders/labels";
import {
  ITEM_ERROR_PREFIX,
  checkoutDetailsSchema,
  parseItemError,
} from "@/features/orders/schemas";
import { formatShippingAddress } from "@/features/locations/format";
import { authClient } from "@/lib/auth/client";
import { useCart } from "@/lib/cart/cart-provider";
import type { CartItem } from "@/lib/cart/types";
import type { PaymentMethod } from "@/lib/domain/constants";
import { formatPHP } from "@/lib/utils/format";
import { EMPTY_SELECTION } from "./address-fields";
import { CartReviewStep, lineProblem, type LineLimit } from "./cart-review-step";
import { clearAttemptKey, getAttemptKey } from "./checkout-attempt";
import { CheckoutSteps } from "./checkout-steps";
import { CheckoutSummary } from "./checkout-summary";
import {
  DetailsStep,
  type CheckoutDetailsState,
  type DetailsErrors,
} from "./details-step";
import { PaymentStep } from "./payment-step";

export type CheckoutPrefill = { email: string; name: string; phone: string };

const subscribeNoop = () => () => {};
/** False during SSR/hydration, true afterwards (the cart only exists in the browser). */
function useHydrated(): boolean {
  return useSyncExternalStore(subscribeNoop, () => true, () => false);
}

const DETAIL_KEYS: Record<string, keyof CheckoutDetailsState> = {
  contactEmail: "contactEmail",
  "shipping.name": "name",
  "shipping.phone": "phone",
  "shipping.address": "address",
  "shipping.barangayCode": "barangayCode",
  notes: "notes",
};

function toDetailsErrors(fieldErrors: Record<string, string>): DetailsErrors {
  const out: DetailsErrors = {};
  for (const [path, message] of Object.entries(fieldErrors)) {
    const key = DETAIL_KEYS[path];
    if (key) out[key] ??= message;
  }
  return out;
}

const STEP_TITLES = [
  "Review your cart",
  "Contact and shipping",
  "Payment method",
  "Review and place order",
] as const;

export function CheckoutFlow({
  mayaEnabled,
  shippingFeeCents,
  hasSession,
  registered,
  prefill,
  paymentNotice,
}: {
  mayaEnabled: boolean;
  shippingFeeCents: number;
  /** A session (guest or registered) already exists. */
  hasSession: boolean;
  /** The session belongs to a registered (non-guest) account. */
  registered: boolean;
  prefill: CheckoutPrefill;
  /** Set when Maya sent the customer back without a completed payment. */
  paymentNotice?: "failed" | "cancelled";
}) {
  const hydrated = useHydrated();
  const {
    items: allItems,
    selectedItems: items,
    selectedCount: count,
    selectedSubtotalCents: subtotalCents,
    open: openCart,
    setQuantity,
    remove,
    refresh,
  } = useCart();

  const [step, setStep] = useState(1);
  const [details, setDetails] = useState<CheckoutDetailsState>({
    contactEmail: prefill.email,
    name: prefill.name,
    phone: prefill.phone,
    address: "",
    ...EMPTY_SELECTION,
    notes: "",
  });
  const [detailErrors, setDetailErrors] = useState<DetailsErrors>({});
  const [methodError, setMethodError] = useState<string | undefined>();
  const [limits, setLimits] = useState<Record<string, LineLimit>>({});
  const [pending, setPending] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [sessionReady, setSessionReady] = useState(hasSession);

  const [priceNotice, setPriceNotice] = useState<string | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(false);

  // Coming back from Maya via the back button restores this page from the
  // bfcache with the "redirecting" screen; show the form again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setRedirecting(false);
        setPending(false);
      }
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // Live prices/stock on the review steps (server totals stay authoritative, ORD-13).
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });
  const quoteStep = step === 1 || step === 4;
  const hasItems = items.length > 0;
  // Re-quote when the set of ticked products changes (the drawer can change it).
  const selectedIds = items
    .map((i) => i.productId)
    .sort()
    .join(",");
  useEffect(() => {
    if (!hydrated || !quoteStep || !hasItems) return;
    let cancelled = false;
    const lines = itemsRef.current;
    quoteCartAction({
      items: lines.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    })
      .then((res) => {
        if (cancelled || !res.ok) return;
        const byId = new Map(res.data.lines.map((l) => [l.productId, l]));
        const nextLimits: Record<string, LineLimit> = {};
        const updates: { productId: string; unitPriceCents: number; maxQuantity: number }[] = [];
        const changed: string[] = [];
        for (const item of lines) {
          const live = byId.get(item.productId);
          if (!live) {
            nextLimits[item.productId] = { kind: "unavailable" };
            continue;
          }
          if (live.unitPriceCents !== item.unitPriceCents) changed.push(item.name);
          if (live.stock < item.quantity) {
            nextLimits[item.productId] = { kind: "stock", available: live.stock };
          }
          updates.push({
            productId: item.productId,
            unitPriceCents: live.unitPriceCents,
            maxQuantity: live.stock,
          });
        }
        setLimits(nextLimits);
        refresh(updates);
        if (changed.length > 0) {
          setPriceNotice(
            `Prices changed for ${changed.join(", ")}. The totals below show the latest prices.`,
          );
        }
      })
      .catch(() => {
        // Best effort: the server validates everything again when ordering.
      });
    return () => {
      cancelled = true;
    };
  }, [hydrated, quoteStep, step, hasItems, selectedIds, refresh]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step;
      headingRef.current?.focus();
    }
  }, [step]);

  const nothingSelected = items.length === 0;
  // Nothing ticked: go back to step 1 (adjusting state during render) so
  // re-ticking a line does not jump to a later step.
  if (nothingSelected && step !== 1) setStep(1);
  const activeStep = nothingSelected ? 1 : step;
  const blocked = items.some((i) => lineProblem(i, limits[i.productId]) !== null);
  const method: PaymentMethod = "maya";

  function patchDetails(patch: Partial<CheckoutDetailsState>) {
    setDetails((d) => ({ ...d, ...patch }));
    setDetailErrors((e) => {
      const next = { ...e };
      for (const k of Object.keys(patch) as (keyof CheckoutDetailsState)[]) delete next[k];
      return next;
    });
  }

  function validateDetails() {
    const result = checkoutDetailsSchema.safeParse({
      contactEmail: details.contactEmail,
      shipping: {
        name: details.name,
        phone: details.phone,
        barangayCode: details.barangayCode,
        address: details.address,
      },
      notes: details.notes,
    });
    const raw: Record<string, string> = {};
    if (!result.success) {
      for (const issue of result.error.issues) raw[issue.path.join(".")] ??= issue.message;
    }
    // Every unselected level gets its own message (the schema only knows the barangay code).
    const levels = [
      ["regionCode", "Choose your region."],
      ["provinceCode", "Choose your province or independent city."],
      ["cityCode", "Choose your city or municipality."],
      ["barangayCode", "Choose your barangay."],
    ] as const;
    const levelErrors: DetailsErrors = {};
    for (const [key, message] of levels) {
      if (!details[key]) levelErrors[key] = message;
    }
    const errors = { ...toDetailsErrors(raw), ...levelErrors };
    setDetailErrors(errors);
    return Object.keys(errors).length === 0;
  }

  function next() {
    setFormError(null);
    if (activeStep === 2 && !validateDetails()) return;
    setStep(Math.min(4, activeStep + 1));
  }

  function back() {
    setFormError(null);
    setStep(Math.max(1, activeStep - 1));
  }

  async function ensureGuestSession(): Promise<boolean> {
    const { error } = await authClient.signIn.anonymous();
    if (error) return false;
    setSessionReady(true);
    return true;
  }

  async function placeOrder() {
    if (pending) return;
    setFormError(null);
    if (!validateDetails()) {
      setStep(2);
      return;
    }
    if (items.length === 0 || blocked) {
      setStep(1);
      return;
    }

    const payload = {
      items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      shipping: {
        name: details.name,
        phone: details.phone,
        barangayCode: details.barangayCode,
        address: details.address,
      },
      contactEmail: details.contactEmail,
      notes: details.notes,
      paymentMethod: method,
    };
    const fingerprint = JSON.stringify({
      ...payload,
      items: [...payload.items].sort((a, b) => a.productId.localeCompare(b.productId)),
    });

    setPending(true);
    try {
      const idempotencyKey = getAttemptKey(fingerprint);
      if (!sessionReady && !(await ensureGuestSession())) {
        setFormError("We could not start your guest checkout. Please try again.");
        return;
      }
      let res = await placeOrderAction({ ...payload, idempotencyKey });
      if (!res.ok && res.code === "UNAUTHORIZED" && (await ensureGuestSession())) {
        res = await placeOrderAction({ ...payload, idempotencyKey });
      }

      if (res.ok) {
        setRedirecting(true);
        // No order exists yet (it is created once the payment is confirmed).
        // Keep the cart and attempt key so coming back (cancel/back button) lets the
        // customer try again. The success page clears the cart.
        window.location.assign(res.data.redirectUrl);
        return;
      }

      // The server rejected the attempt (nothing is pending under this key).
      clearAttemptKey();
      const fe = res.fieldErrors ?? {};
      const itemLimits: Record<string, LineLimit> = {};
      for (const [key, value] of Object.entries(fe)) {
        if (!key.startsWith(ITEM_ERROR_PREFIX)) continue;
        const parsed = parseItemError(value);
        if (parsed) itemLimits[key.slice(ITEM_ERROR_PREFIX.length)] = parsed;
      }
      if (Object.keys(itemLimits).length > 0) {
        setLimits((prev) => ({ ...prev, ...itemLimits }));
        setStep(1);
        toast.error(res.error);
        return;
      }
      const detailsFromServer = toDetailsErrors(fe);
      if (Object.keys(detailsFromServer).length > 0) {
        setDetailErrors(detailsFromServer);
        setStep(2);
      } else if (fe.paymentMethod) {
        setMethodError(fe.paymentMethod);
        setStep(3);
      }
      setFormError(res.error);
      toast.error(res.error);
    } catch {
      // Outcome unknown (network). The attempt key is kept, so retrying is safe.
      setFormError(
        "We could not reach the server. Your order may not have been placed. Please try again; you will not be charged twice.",
      );
    } finally {
      setPending(false);
    }
  }

  function removeItem(item: CartItem) {
    remove(item.productId);
    toast.success(`Removed ${item.name} from your cart.`);
  }

  if (!hydrated) return <CheckoutSkeleton />;

  if (redirecting) {
    return (
      <div role="status" className="flex flex-col items-center gap-3 py-24 text-center">
        <Spinner className="size-8 text-brand" label="Redirecting" />
        <p className="text-lg font-semibold">Taking you to secure payment...</p>
      </div>
    );
  }

  const isLast = activeStep === 4;

  return (
    <div className="flex flex-col gap-6">
      <CheckoutSteps current={activeStep} />

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="checkout-step-title" className="flex min-w-0 flex-col gap-5">
          <h2
            id="checkout-step-title"
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-semibold outline-none"
          >
            {STEP_TITLES[activeStep - 1]}
          </h2>

          {paymentNotice && !noticeDismissed ? (
            <p
              role="status"
              className="flex items-start justify-between gap-3 rounded-md border border-line bg-brand-50 px-3 py-2 text-sm"
            >
              <span>
                {paymentNotice === "cancelled" ? "Payment was cancelled." : "Payment was not completed."}{" "}
                Nothing was charged. You can try again.
              </span>
              <button
                type="button"
                onClick={() => setNoticeDismissed(true)}
                className="shrink-0 cursor-pointer underline hover:text-brand"
              >
                Dismiss
              </button>
            </p>
          ) : null}

          {formError ? (
            <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm text-danger">
              {formError}
            </p>
          ) : null}

          {priceNotice ? (
            <p
              role="status"
              className="flex items-start justify-between gap-3 rounded-md border border-line bg-brand-50 px-3 py-2 text-sm"
            >
              <span>{priceNotice}</span>
              <button
                type="button"
                onClick={() => setPriceNotice(null)}
                className="shrink-0 cursor-pointer underline hover:text-brand"
              >
                Dismiss
              </button>
            </p>
          ) : null}

          {activeStep === 1 ? (
            <CartReviewStep
              items={items}
              cartHasItems={allItems.length > 0}
              onOpenCart={openCart}
              limits={limits}
              disabled={pending}
              onQuantity={setQuantity}
              onRemove={removeItem}
            />
          ) : null}

          {activeStep === 2 ? (
            <>
              {!registered ? (
                <p className="text-sm text-ink-muted">
                  Checking out as a guest.{" "}
                  <LoginLink next="/checkout" className="cursor-pointer underline hover:text-brand">
                    Have an account? Sign in with Google or Facebook
                  </LoginLink>
                </p>
              ) : null}
              <DetailsStep
                value={details}
                errors={detailErrors}
                disabled={pending}
                onChange={patchDetails}
              />
            </>
          ) : null}

          {activeStep === 3 ? (
            <PaymentStep
              mayaEnabled={mayaEnabled}
              error={methodError}
            />
          ) : null}

          {activeStep === 4 ? (
            <ReviewStep
              items={items}
              details={details}
              method={method}
              shippingFeeCents={shippingFeeCents}
              subtotalCents={subtotalCents}
              registered={registered}
              onEdit={setStep}
            />
          ) : null}

          {activeStep === 4 && !mayaEnabled ? (
            <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm text-danger">
              Online payment is unavailable right now, please try again later.
            </p>
          ) : null}

          {!nothingSelected ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              {activeStep > 1 ? (
                <Button
                  variant="outline"
                  disabled={pending}
                  icon={<ArrowLeft aria-hidden className="size-4" />}
                  onClick={back}
                >
                  Back
                </Button>
              ) : (
                <Link href="/products" className={buttonClasses({ variant: "outline" })}>
                  <ShoppingBag aria-hidden className="size-4" />
                  Keep shopping
                </Link>
              )}
              {isLast ? (
                <Button
                  size="lg"
                  loading={pending}
                  disabled={blocked || !mayaEnabled}
                  icon={<Truck aria-hidden className="size-4" />}
                  onClick={placeOrder}
                >
                  Place order and pay
                </Button>
              ) : (
                <Button
                  disabled={pending || (activeStep === 1 && (blocked || nothingSelected))}
                  icon={<ArrowRight aria-hidden className="size-4" />}
                  onClick={next}
                >
                  Continue
                </Button>
              )}
            </div>
          ) : null}
        </section>

        {!nothingSelected ? (
          <CheckoutSummary
            subtotalCents={subtotalCents}
            shippingFeeCents={shippingFeeCents}
            itemCount={count}
          />
        ) : null}
      </div>
    </div>
  );
}

function ReviewStep({
  items,
  details,
  method,
  shippingFeeCents,
  subtotalCents,
  registered,
  onEdit,
}: {
  items: readonly CartItem[];
  details: CheckoutDetailsState;
  method: PaymentMethod;
  shippingFeeCents: number;
  subtotalCents: number;
  registered: boolean;
  onEdit: (step: number) => void;
}) {
  const block = "rounded-md border border-line p-4";
  const edit = (step: number, label: string) => (
    <button
      type="button"
      onClick={() => onEdit(step)}
      className="inline-flex cursor-pointer items-center gap-1 text-sm text-brand underline-offset-2 hover:underline"
    >
      <Pencil aria-hidden className="size-3.5" />
      Edit<span className="sr-only"> {label}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className={block}>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Items</h3>
          {edit(1, "items")}
        </div>
        <ul className="divide-y divide-line text-sm">
          {items.map((i) => (
            <li key={i.productId} className="flex justify-between gap-3 py-2 first:pt-0 last:pb-0">
              <span className="min-w-0">
                {i.name} <span className="text-ink-muted">&times; {i.quantity}</span>
              </span>
              <span className="font-medium">{formatPHP(i.unitPriceCents * i.quantity)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className={block}>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Contact and shipping</h3>
          {edit(2, "contact and shipping")}
        </div>
        <address className="text-sm not-italic">
          <p className="font-medium">{details.name}</p>
          <p className="whitespace-pre-line text-ink-muted">
            {details.place ? formatShippingAddress(details.address, details.place) : details.address}
          </p>
          <p>{details.phone}</p>
          <p className="text-ink-muted">{details.contactEmail}</p>
          {details.notes ? <p className="mt-2">Notes: {details.notes}</p> : null}
        </address>
      </div>
      <div className={block}>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Payment</h3>
          {edit(3, "payment method")}
        </div>
        <p className="text-sm">{PAYMENT_METHOD_LABEL[method]}</p>
      </div>
      <p className="text-sm font-semibold">
        Total to pay: {formatPHP(subtotalCents + shippingFeeCents)}
      </p>
      {!registered ? (
        <p className="text-sm text-ink-muted">
          You are checking out as a guest.{" "}
          <LoginLink next="/checkout" className="cursor-pointer underline hover:text-brand">
            Have an account? Sign in with Google or Facebook
          </LoginLink>
        </p>
      ) : null}
    </div>
  );
}

export function CheckoutSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-hidden>
      <Skeleton className="h-8 w-full" />
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
        <Skeleton className="h-48 w-full" />
      </div>
    </div>
  );
}
