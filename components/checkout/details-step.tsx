"use client";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AddressFields, type AddressSelection } from "./address-fields";

export type CheckoutDetailsState = AddressSelection & {
  contactEmail: string;
  name: string;
  phone: string;
  /** Specific address: house/unit, street, landmark, postal code. */
  address: string;
  notes: string;
};

export type DetailsErrors = Partial<Record<keyof CheckoutDetailsState, string>>;

/** Step 2: contact + shipping. Validation lives in the shared zod schema. */
export function DetailsStep({
  value,
  errors,
  disabled,
  onChange,
}: {
  value: CheckoutDetailsState;
  errors: DetailsErrors;
  disabled?: boolean;
  onChange: (patch: Partial<CheckoutDetailsState>) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Input
          name="contactEmail"
          type="email"
          label="Contact email"
          hint="We use this for your order confirmation and to look up guest orders."
          autoComplete="email"
          required
          disabled={disabled}
          value={value.contactEmail}
          error={errors.contactEmail}
          onChange={(e) => onChange({ contactEmail: e.target.value })}
        />
      </div>
      <Input
        name="name"
        label="Recipient name"
        autoComplete="name"
        required
        disabled={disabled}
        value={value.name}
        error={errors.name}
        onChange={(e) => onChange({ name: e.target.value })}
      />
      <Input
        name="phone"
        type="tel"
        label="Phone number"
        autoComplete="tel"
        required
        disabled={disabled}
        value={value.phone}
        error={errors.phone}
        onChange={(e) => onChange({ phone: e.target.value })}
      />
      <AddressFields
        value={value}
        errors={errors}
        disabled={disabled}
        onChange={onChange}
      />
      <div className="sm:col-span-2">
        <Textarea
          name="address"
          label="Specific address"
          hint="House/unit number, street, building or landmark, postal code."
          autoComplete="address-line1"
          maxLength={300}
          rows={3}
          required
          disabled={disabled}
          value={value.address}
          error={errors.address}
          onChange={(e) => onChange({ address: e.target.value })}
        />
      </div>
      <div className="sm:col-span-2">
        <Textarea
          name="notes"
          label="Order notes (optional)"
          rows={2}
          maxLength={500}
          disabled={disabled}
          value={value.notes}
          error={errors.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
        />
      </div>
    </div>
  );
}
