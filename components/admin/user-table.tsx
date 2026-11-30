import Link from "next/link";
import type { AdminUserSummary } from "@/features/users/types";
import { LocalDate } from "@/components/ui/local-date";
import { GuestBadge, RoleBadge, UserStatusBadge } from "./status-badges";

export function UserTable({ users }: { users: AdminUserSummary[] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-192 border-collapse text-left text-sm">
        <caption className="sr-only">Users</caption>
        <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
          <tr>
            <th scope="col" className="px-3 py-2.5 font-medium">Name</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Email</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Phone</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Role</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Joined</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {users.map((u) => (
            <tr key={u.id}>
              <td className="px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/admin/users/${u.id}`} className="font-medium hover:text-brand hover:underline">
                    {u.isAnonymous ? "Guest" : u.name}
                  </Link>
                  {u.isAnonymous ? <GuestBadge /> : null}
                </div>
              </td>
              <td className="max-w-64 truncate px-3 py-2.5">{u.email}</td>
              <td className="px-3 py-2.5 whitespace-nowrap">{u.phone ?? <span className="text-ink-muted">-</span>}</td>
              <td className="px-3 py-2.5">
                <RoleBadge role={u.role} />
              </td>
              <td className="px-3 py-2.5">
                <UserStatusBadge status={u.status} />
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                <LocalDate value={u.createdAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
