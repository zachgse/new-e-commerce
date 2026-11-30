import { formatMoney } from "@/lib/domain/money";

/** Format integer cents as Philippine pesos (delegates to the domain helper). */
export function formatPHP(cents: number): string {
  return formatMoney(cents);
}
