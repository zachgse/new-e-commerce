"use server";

import { updateTag } from "next/cache";
import type { ActionResult } from "@/lib/actions/result";
import { parseInput, runAction } from "@/lib/actions/run-action";
import { requireAdmin } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { afterCancel, invalidateOrderPages } from "@/features/orders/after-write";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import {
  cancelProposalSchema,
  confirmProposalSchema,
  type CancelProposalResult,
  type ConfirmProposalResult,
} from "./protocol";
import { cancelProposal, confirmProposal, type ConfirmHooks } from "./proposal-service";

// Server actions for the admin assistant's confirm / cancel buttons (D14).
// requireAdmin() first (AUTH-05); the service re-checks ownership, expiry and
// single use. These are the only way an assistant proposal changes data.

// The same invalidation the admin form actions run (products, categories, orders).
const hooks: ConfirmHooks = {
  productsChanged(slugs) {
    updateTag(productsTag);
    updateTag(categoriesTag);
    for (const slug of new Set(slugs)) updateTag(productTag(slug));
  },
  categoriesChanged() {
    updateTag(productsTag);
    updateTag(categoriesTag);
  },
  orderChanged(orderId) {
    invalidateOrderPages(orderId);
  },
  orderCancelled(orderId, result) {
    return afterCancel(orderId, result);
  },
};

export async function confirmProposalAction(input: unknown): Promise<ActionResult<ConfirmProposalResult>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    return confirmProposal(db, admin, parseInput(confirmProposalSchema, input), hooks);
  });
}

export async function cancelProposalAction(input: unknown): Promise<ActionResult<CancelProposalResult>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    const { id } = parseInput(cancelProposalSchema, input);
    return cancelProposal(db, admin, id);
  });
}
