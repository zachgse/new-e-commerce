import type { ReactNode } from "react";
import Image from "next/image";
import { ExternalLink, ImageIcon } from "lucide-react";
import { COURIER_LABEL, COURIER_TRACKING_URL, PAYMENT_METHOD_LABEL } from "@/features/orders/labels";
import type { OrderDetailDto, OrderTrackingDto } from "@/features/orders/types";
import { formatPHP } from "@/lib/utils/format";
import { LocalDate } from "@/components/ui/local-date";
import { TrackingCopy } from "./tracking-copy";
import { OrderTimeline } from "./order-timeline";
import { OrderStatusBadge, PaymentStatusBadge } from "./status-badges";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-md border border-line p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 text-sm">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

/**
 * Read-only order view (info, items, payment, shipping, timeline). A public
 * tracking order (OrderTrackingDto) has no shipping section.
 */
export function OrderDetailView({
  order,
  actions,
}: {
  order: OrderDetailDto | OrderTrackingDto;
  /** Rendered next to the title (e.g. the cancel button). */
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Order {order.orderNumber}</h1>
          <p className="text-sm text-ink-muted">
            Placed <LocalDate value={order.createdAt} withTime />
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <OrderStatusBadge status={order.status} />
            <PaymentStatusBadge status={order.paymentStatus} />
          </div>
          {"autoDeliverAt" in order && order.autoDeliverAt && order.status === "shipped" ? (
            <p className="mt-2 text-sm text-ink-muted">
              This order will be marked delivered automatically on or after{" "}
              <LocalDate value={order.autoDeliverAt} className="font-medium text-ink" />.
            </p>
          ) : null}
        </div>
        {actions}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Section title="Items">
            <ul className="divide-y divide-line">
              {order.items.map((item) => (
                <li key={item.id} className="flex gap-3 py-3 first:pt-0 last:pb-0">
                  <span className="relative size-16 shrink-0 overflow-hidden rounded-md bg-brand-50">
                    {item.image ? (
                      <Image src={item.image} alt="" fill sizes="64px" className="object-cover" />
                    ) : (
                      <span className="flex size-full items-center justify-center text-brand-300">
                        <ImageIcon aria-hidden className="size-5" />
                      </span>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-medium">{item.name}</p>
                    <p className="text-sm text-ink-muted">
                      {formatPHP(item.unitPriceCents)} &times; {item.quantity}
                    </p>
                  </div>
                  <p className="text-sm font-semibold">{formatPHP(item.lineTotalCents)}</p>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Status timeline">
            <OrderTimeline history={order.history} />
          </Section>
        </div>

        <div className="flex flex-col gap-6">
          <Section title="Payment">
            <dl className="flex flex-col gap-2">
              <Row label="Method">{PAYMENT_METHOD_LABEL[order.paymentMethod]}</Row>
              <Row label="Status">
                <PaymentStatusBadge status={order.paymentStatus} />
              </Row>
              <Row label="Subtotal">{formatPHP(order.subtotalCents)}</Row>
              <Row label="Shipping">{formatPHP(order.shippingFeeCents)}</Row>
              {order.discountCents > 0 ? (
                <Row label="Discount">-{formatPHP(order.discountCents)}</Row>
              ) : null}
              <div className="mt-1 flex items-center justify-between border-t border-line pt-3 text-base font-semibold">
                <dt>Total</dt>
                <dd>{formatPHP(order.totalCents)}</dd>
              </div>
            </dl>
            {order.paymentMethod === "cod" && order.paymentStatus === "unpaid" ? (
              <p className="mt-3 text-xs text-ink-muted">Pay in cash when your order arrives.</p>
            ) : null}
          </Section>

          {order.trackingNumber && order.courier ? (
            <Section title="Shipment">
              <dl className="flex flex-col gap-2">
                <Row label="Courier">{COURIER_LABEL[order.courier]}</Row>
                <Row label="Tracking no.">
                  <TrackingCopy value={order.trackingNumber} />
                </Row>
                {order.shippedAt ? (
                  <Row label="Shipped">
                    <LocalDate value={order.shippedAt} />
                  </Row>
                ) : null}
              </dl>
              <a
                href={COURIER_TRACKING_URL[order.courier]}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand underline-offset-2 hover:underline"
              >
                Track on {COURIER_LABEL[order.courier]}
                <ExternalLink aria-hidden className="size-4" />
              </a>
            </Section>
          ) : null}

          {"shipping" in order ? (
            <Section title="Shipping">
              <address className="text-sm not-italic">
                <p className="font-medium">{order.shipping.name}</p>
                <p className="whitespace-pre-line text-ink-muted">{order.shipping.address}</p>
                <p className="mt-1">{order.shipping.phone}</p>
                <p className="text-ink-muted">{order.contactEmail}</p>
              </address>
              {order.notes ? (
                <p className="mt-3 border-t border-line pt-3 text-sm">
                  <span className="text-ink-muted">Notes: </span>
                  {order.notes}
                </p>
              ) : null}
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
