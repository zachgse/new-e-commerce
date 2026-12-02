import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, formCsrfMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { anonymous } from "better-auth/plugins";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import * as z from "zod";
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
/** Passed to Better Auth and used by the sign-in pre-check. */
const MAX_PASSWORD_LENGTH = 128;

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
    // Customers: Google + Facebook OAuth only; guests use the anonymous plugin.
    // Admins may additionally use email+password (credential account rows are
    // created by the seed script only; no sign-up, verification or reset).
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
    },
    // Password endpoints we don't use. (No "forget-password" alias exists in this
    // Better Auth version; "/reset-password/:token" can't work without a
    // sendResetPassword callback, which we never configure.)
    disabledPaths: [
      "/sign-up/email",
      "/request-password-reset",
      "/reset-password",
      "/change-password",
      "/verify-password",
    ],
    hooks: {
      // Server-side admin-only enforcement for password sign-in. Every refusal
      // uses the same error as a bad password so roles/accounts can't be probed.
      //
      // This hook runs BEFORE the endpoint's own body-schema validation, CSRF
      // middleware, email-format check and password-length check. Anything
      // those would later reject (with a different status) must therefore be
      // rejected here with the same generic 401 for every caller, otherwise an
      // admin email would answer 400/403 while any other email answers 401.
      // (Router-level origin/callbackURL checks already ran before this hook.)
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/email") return;
        const deny = () =>
          new APIError("UNAUTHORIZED", {
            message: "Invalid email or password",
            code: "INVALID_EMAIL_OR_PASSWORD",
          });
        // Role-independent Fetch-Metadata CSRF check (403), the same one the
        // endpoint would run after this hook.
        await formCsrfMiddleware(ctx);
        const body = ctx.body as
          | { email?: unknown; password?: unknown; callbackURL?: unknown; rememberMe?: unknown }
          | null
          | undefined;
        const rawEmail = body?.email;
        const password = body?.password;
        // Mirror the endpoint's body schema and post-hook checks, untrimmed.
        if (
          typeof rawEmail !== "string" ||
          typeof password !== "string" ||
          (body?.callbackURL !== undefined && typeof body.callbackURL !== "string") ||
          (body?.rememberMe !== undefined && typeof body.rememberMe !== "boolean") ||
          !z.email().safeParse(rawEmail).success ||
          password.length > MAX_PASSWORD_LENGTH
        ) {
          throw deny();
        }
        const [u] = await db
          .select({ role: users.role, status: users.status, isAnonymous: users.isAnonymous })
          .from(users)
          .where(eq(users.email, rawEmail.toLowerCase()))
          .limit(1);
        if (!u || u.role !== "admin" || u.status !== "active" || u.isAnonymous) {
          // Equalize timing with the admin path (Better Auth does the same for
          // unknown users) so response time doesn't reveal admin emails.
          await ctx.context.password.hash(password);
          throw deny();
        }
      }),
    },
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        mapProfileToUser: (profile) => ({
          firstName: profile.given_name ?? "",
          lastName: profile.family_name ?? "",
        }),
      },
      facebook: {
        clientId: env.FACEBOOK_CLIENT_ID,
        clientSecret: env.FACEBOOK_CLIENT_SECRET,
        // "email" and "public_profile" scopes are requested by default.
        fields: ["first_name", "last_name"],
        mapProfileToUser: (profile) => ({
          firstName: (profile as { first_name?: string }).first_name ?? "",
          lastName: (profile as { last_name?: string }).last_name ?? "",
        }),
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        // Google only: Better Auth's Facebook provider always reports
        // emailVerified=false, so trusting it would let an unverified Facebook
        // email take over an existing account (including the seeded admin).
        // An untrusted provider hitting an existing email gets
        // ?error=account_not_linked.
        trustedProviders: ["google"],
      },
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
          before: async (user) => {
            // Defensive: Better Auth already redirects with error=email_not_found
            // for OAuth profiles without an email. Guests carry a generated
            // @guest.pasabuy.local address, so they pass.
            if (typeof user.email !== "string" || user.email.trim() === "") {
              throw new APIError("BAD_REQUEST", {
                message: "EMAIL_REQUIRED",
                code: "EMAIL_REQUIRED",
              });
            }
            return {
              data: {
                ...user,
                email: user.email.trim().toLowerCase(),
                // Defensive (USER-07): self-registration is always a customer.
                role: "customer",
                status: "active",
              },
            };
          },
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
                // `code` makes the OAuth callback redirect to errorCallbackURL
                // with ?error=ACCOUNT_DEACTIVATED instead of a raw JSON error.
                code: "ACCOUNT_DEACTIVATED",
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
          const fromId = anonymousUser.user.id;
          const toId = newUser.user.id;
          await db.transaction(async (tx) => {
            // orders_user_idempotency_unique is (user_id, idempotency_key): drop
            // the key on guest orders whose key the target user already has.
            const existing = await tx
              .select({ key: orders.idempotencyKey })
              .from(orders)
              .where(and(eq(orders.userId, toId), isNotNull(orders.idempotencyKey)));
            const keys = existing.flatMap((r) => (r.key ? [r.key] : []));
            if (keys.length > 0) {
              await tx
                .update(orders)
                .set({ idempotencyKey: null })
                .where(and(eq(orders.userId, fromId), inArray(orders.idempotencyKey, keys)));
            }
            await tx.update(orders).set({ userId: toId }).where(eq(orders.userId, fromId));
          });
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
