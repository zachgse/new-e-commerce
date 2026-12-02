import { Suspense } from "react";
import { redirect } from "next/navigation";
import { loginUrl, safeNextPath } from "@/lib/auth/redirect";

/** Sign-up no longer exists (OAuth only, D3): open the header login dropdown instead. */
async function Content({ searchParams }: { searchParams: PageProps<"/signup">["searchParams"] }) {
  const raw = (await searchParams).next;
  redirect(loginUrl(safeNextPath(Array.isArray(raw) ? raw[0] : raw)));
  return null;
}

export default function Page({ searchParams }: PageProps<"/signup">) {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-md px-4 py-16" aria-busy="true" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}
