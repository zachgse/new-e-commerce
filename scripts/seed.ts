import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../lib/db/schema";
import type { CategoryStatus, ProductStatus } from "../lib/domain/constants";

try {
  process.loadEnvFile();
} catch {
  // .env optional
}

type SeedProduct = {
  slug: string;
  name: string;
  category: string;
  amount: string;
  stock: number;
  color: string;
  description: string;
  status?: ProductStatus;
};

type SeedCategory = {
  slug: string;
  name: string;
  description: string;
  status: CategoryStatus;
};

const CATEGORIES: SeedCategory[] = [
  { slug: "snacks", name: "Snacks", description: "Chips, wafers, and sweet treats.", status: "active" },
  { slug: "beverages", name: "Beverages", description: "Coffee, juices, and teas.", status: "active" },
  { slug: "pantry", name: "Pantry", description: "Sauces, condiments, and cooking staples.", status: "active" },
  { slug: "home", name: "Home", description: "Handcrafted home goods and decor.", status: "active" },
  { slug: "beauty", name: "Beauty", description: "Natural skin and body care.", status: "active" },
];

const PRODUCTS: SeedProduct[] = [
  // Snacks
  { slug: "choco-crunch-wafers", name: "Choco Crunch Wafers", category: "Snacks", amount: "85.00", stock: 120, color: "#8B5E3C", description: "Crispy wafer sticks with a rich chocolate filling." },
  { slug: "sweet-corn-chips", name: "Sweet Corn Chips", category: "Snacks", amount: "45.50", stock: 200, color: "#E0A526", description: "Lightly salted, golden corn chips." },
  { slug: "dried-mango-pack", name: "Dried Mango Pack", category: "Snacks", amount: "180.00", stock: 60, color: "#F08A24", description: "Sweet dried mango slices, 200g." },
  { slug: "peanut-brittle-box", name: "Peanut Brittle Box", category: "Snacks", amount: "120.00", stock: 2, color: "#B7791F", description: "Classic crunchy peanut brittle. Limited stock." },
  // Beverages
  { slug: "kapeng-barako-250g", name: "Kapeng Barako 250g", category: "Beverages", amount: "320.00", stock: 45, color: "#5A3A2E", description: "Bold ground coffee from Batangas." },
  { slug: "calamansi-juice-1l", name: "Calamansi Juice 1L", category: "Beverages", amount: "95.00", stock: 80, color: "#7BB241", description: "Refreshing calamansi concentrate." },
  { slug: "salabat-ginger-tea", name: "Salabat Ginger Tea", category: "Beverages", amount: "150.00", stock: 0, color: "#C9A227", description: "Instant ginger tea sachets. Currently sold out." },
  // Pantry
  { slug: "premium-patis-350ml", name: "Premium Patis 350ml", category: "Pantry", amount: "70.00", stock: 90, color: "#A0522D", description: "Naturally fermented fish sauce." },
  { slug: "coconut-vinegar-500ml", name: "Coconut Vinegar 500ml", category: "Pantry", amount: "55.00", stock: 150, color: "#D8C98B", description: "Traditional sukang tuba." },
  { slug: "bagoong-alamang-jar", name: "Bagoong Alamang Jar", category: "Pantry", amount: "135.00", stock: 70, color: "#C2577A", description: "Sauteed shrimp paste, ready to eat." },
  // Home
  { slug: "woven-abaca-basket", name: "Woven Abaca Basket", category: "Home", amount: "650.00", stock: 25, color: "#9C7A4B", description: "Handwoven storage basket." },
  { slug: "capiz-candle-holder", name: "Capiz Candle Holder", category: "Home", amount: "420.00", stock: 18, color: "#7F534B", description: "Capiz shell tea light holder." },
  { slug: "banig-table-mat", name: "Banig Table Mat", category: "Home", amount: "240.00", stock: 40, color: "#3E8E7E", description: "Colorful woven table mat." },
  // Beauty
  { slug: "virgin-coconut-oil-250ml", name: "Virgin Coconut Oil 250ml", category: "Beauty", amount: "275.00", stock: 55, color: "#4F9DA6", description: "Cold-pressed, multi-purpose oil." },
  { slug: "calamansi-soap-bar", name: "Calamansi Soap Bar", category: "Beauty", amount: "99.00", stock: 110, color: "#9BC53D", description: "Brightening handmade soap." },
  { slug: "lemongrass-body-balm", name: "Lemongrass Body Balm", category: "Beauty", amount: "210.00", stock: 35, color: "#6A994E", description: "Soothing balm with lemongrass." },
  // Non-active examples
  { slug: "festival-gift-set", name: "Festival Gift Set", category: "Home", amount: "1500.00", stock: 10, color: "#6C5B7B", description: "Hidden from the storefront (inactive).", status: "inactive" },
  { slug: "discontinued-sampler", name: "Discontinued Sampler", category: "Snacks", amount: "99.00", stock: 0, color: "#888888", description: "No longer offered (archived).", status: "archived" },
];

function svgFor(p: SeedProduct): string {
  const label = p.name.replace(/&/g, "&amp;");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600" role="img" aria-label="${label}">
  <rect width="600" height="600" fill="${p.color}"/>
  <circle cx="300" cy="250" r="130" fill="#ffffff" fill-opacity="0.18"/>
  <rect x="210" y="170" width="180" height="160" rx="22" fill="#ffffff" fill-opacity="0.85"/>
  <text x="300" y="455" font-family="Arial, Helvetica, sans-serif" font-size="34" font-weight="700" fill="#ffffff" text-anchor="middle">${label}</text>
  <text x="300" y="500" font-family="Arial, Helvetica, sans-serif" font-size="22" fill="#ffffff" fill-opacity="0.85" text-anchor="middle">${p.category}</text>
</svg>
`;
}

async function main() {
  const adminOnly = process.argv.includes("--admin-only");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "").trim().toLowerCase();
  if (!adminEmail) {
    throw new Error("SEED_ADMIN_EMAIL must be set (the admin's email address)");
  }
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (adminPassword && adminPassword.length < 8) {
    throw new Error("SEED_ADMIN_PASSWORD must be at least 8 characters");
  }

  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool, { schema });
  try {
    async function ensureUser(
      email: string,
      role: "admin" | "customer",
      firstName: string,
      lastName: string,
    ) {
      const [existing] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email));
      let id: string;
      if (!existing) {
        const [row] = await db
          .insert(schema.users)
          .values({
            email,
            role,
            firstName,
            lastName,
            name: `${firstName} ${lastName}`,
            emailVerified: true,
          })
          .returning({ id: schema.users.id });
        id = row.id;
      } else {
        id = existing.id;
        // Admin must be email-verified or Better Auth refuses to link Google.
        const needsVerify = role === "admin" && !existing.emailVerified;
        if (existing.role !== role || needsVerify) {
          await db
            .update(schema.users)
            .set({
              role,
              ...(needsVerify ? { emailVerified: true } : {}),
            })
            .where(eq(schema.users.id, existing.id));
        }
      }
      // No OAuth accounts row: the Google account links to this user on first
      // sign-in because the email matches.
      return { id, created: !existing };
    }

    const { id: adminId, created: adminNew } = await ensureUser(
      adminEmail,
      "admin",
      "Admin",
      "User",
    );

    let passwordStatus = "not configured";
    if (adminPassword) {
      const hash = await hashPassword(adminPassword);
      const [cred] = await db
        .select({ id: schema.accounts.id })
        .from(schema.accounts)
        .where(
          and(
            eq(schema.accounts.providerId, "credential"),
            eq(schema.accounts.userId, adminId),
          ),
        );
      if (cred) {
        await db
          .update(schema.accounts)
          .set({ password: hash, updatedAt: new Date() })
          .where(eq(schema.accounts.id, cred.id));
        passwordStatus = "updated";
      } else {
        await db.insert(schema.accounts).values({
          providerId: "credential",
          accountId: adminId,
          userId: adminId,
          password: hash,
        });
        passwordStatus = "created";
      }
    } else {
      console.log(
        "SEED_ADMIN_PASSWORD not set: password login is not configured for the admin.",
      );
    }

    if (adminOnly) {
      console.log(
        `Seed done (admin only). admin ${adminNew ? "created" : "exists"}, admin password ${passwordStatus}`,
      );
      console.log(
        `Note: SEED_ADMIN_EMAIL (${adminEmail}) can be a Google address (enables Google sign-in too; it links on first sign-in, Facebook cannot link) or any address if only password login is wanted (set SEED_ADMIN_PASSWORD).`,
      );
      return;
    }

    const categoryIds = new Map<string, string>();
    for (const c of CATEGORIES) {
      await db
        .insert(schema.categories)
        .values(c)
        .onConflictDoNothing({ target: schema.categories.slug });
      const [row] = await db
        .select({ id: schema.categories.id })
        .from(schema.categories)
        .where(eq(schema.categories.slug, c.slug));
      categoryIds.set(c.name, row.id);
    }

    const imgDir = path.join(process.cwd(), "public", "seed", "products");
    mkdirSync(imgDir, { recursive: true });
    let inserted = 0;
    for (const p of PRODUCTS) {
      const file = `${p.slug}.svg`;
      const filePath = path.join(imgDir, file);
      if (!existsSync(filePath)) writeFileSync(filePath, svgFor(p));
      const res = await db
        .insert(schema.products)
        .values({
          slug: p.slug,
          name: p.name,
          categoryId: categoryIds.get(p.category)!,
          amount: p.amount,
          stock: p.stock,
          description: p.description,
          status: p.status ?? "active",
          image: `/seed/products/${file}`,
        })
        .onConflictDoNothing({ target: schema.products.slug })
        .returning({ id: schema.products.id });
      inserted += res.length;
    }
    console.log(
      `Seed done. admin ${adminNew ? "created" : "exists"}, admin password ${passwordStatus}, products inserted: ${inserted}/${PRODUCTS.length}`,
    );
    console.log(
      `Note: SEED_ADMIN_EMAIL (${adminEmail}) can be a Google address (enables Google sign-in too; it links on first sign-in, Facebook cannot link) or any address if only password login is wanted (set SEED_ADMIN_PASSWORD).`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
