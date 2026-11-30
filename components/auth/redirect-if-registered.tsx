import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";

/** Server component: registered, active users never see the auth pages. */
export async function RedirectIfRegistered({ to }: { to: string }) {
  const user = await getCurrentUser();
  if (user && !user.isAnonymous && user.status === "active") redirect(to);
  return null;
}
