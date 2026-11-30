import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { anonymous } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accounts, orders, sessions, users, verifications } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";

/**
 * Better Auth (D3). Notes:
 * - Adapter schema keys are Better Auth's model names (user/session/account/
 *   verification) mapped to our plural tables.
 * - No session cookieCache: role/status are always read fresh from the DB.
 * - role/status are `input: false` and also forced server-side in the user
 *   create hook, so a client can never self-assign admin (USER-07).
 */
function createAuth() {
  const env = getEnv();
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
      },
    }),
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        firstName: { type: "string", required: false, defaultValue: "" },
        lastName: { type: "string", required: false, defaultValue: "" },
        phone: { type: "string", required: false },
        role: { type: "string", required: false, defaultValue: "customer", input: false },
        status: { type: "string", required: false, defaultValue: "active", input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              email: user.email.trim().toLowerCase(),
              // Defensive (USER-07): self-registration is always a customer.
              role: "customer",
              status: "active",
            },
          }),
        },
        update: {
          before: async (user) => {
            // Defensive: role/status are never changed through Better Auth
            // (admin changes go straight through Drizzle). The result is merged
            // over the original data, so neutralize with undefined, which the
            // drizzle update skips.
            if ("role" in user || "status" in user) {
              return { data: { role: undefined, status: undefined } };
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const [u] = await db
              .select({ status: users.status })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);
            if (u?.status === "inactive") {
              throw new APIError("FORBIDDEN", {
                message: "This account has been deactivated.",
              });
            }
          },
        },
      },
    },
    plugins: [
      anonymous({
        emailDomainName: "guest.pasabuy.local",
        // The plugin deletes the anonymous user right after this hook, and
        // orders.user_id is ON DELETE RESTRICT, so move orders first.
        onLinkAccount: async ({ anonymousUser, newUser }) => {
          await db
            .update(orders)
            .set({ userId: newUser.user.id })
            .where(eq(orders.userId, anonymousUser.user.id));
        },
      }),
      nextCookies(), // keep last
    ],
  });
}

type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as { __pasabuyAuth?: Auth };

/** Lazy singleton so importing this module never reads env at build time. */
export function getAuth(): Auth {
  return (globalForAuth.__pasabuyAuth ??= createAuth());
}
