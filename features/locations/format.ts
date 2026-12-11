// Pure address composer shared by the checkout review step (client) and the server
// (which composes the text that is stored in orders.shipping_address, ORD-08).
import type { ResolvedBarangay } from "./types";

const BRGY_PREFIX = /^(barangay|brgy\.?)(\s|$)/i;

/**
 * Line 1 is the specific address (house/unit, street, landmark, postal code); line 2 is
 * "Brgy. X, City, Province, Region". The barangay keeps its own prefix when it has one
 * ("Barangay 1"), and an independent city is not repeated as its own province.
 */
export function formatShippingAddress(address: string, place: ResolvedBarangay): string {
  const barangay = BRGY_PREFIX.test(place.barangay) ? place.barangay : `Brgy. ${place.barangay}`;
  const parts = [barangay];
  if (!(place.independentCity && place.city === place.province)) parts.push(place.city);
  parts.push(place.province, place.region);
  return `${address.trim()}\n${parts.join(", ")}`;
}
