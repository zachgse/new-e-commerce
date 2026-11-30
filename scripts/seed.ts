import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { hashPassword } from "better-auth/crypto";
import * as schema from "../lib/db/schema";
import type { ProductStatus } from "../lib/domain/constants";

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
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!adminEmail || !password) {
    throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be set");
  }
  if (process.env.NODE_ENV === "production") {
    // Never create a production admin with the published example password.
    if (password === "ChangeMe123!" || password.length < 12) {
      throw new Error(
        "Refusing to seed in production: set SEED_ADMIN_PASSWORD to a unique value of at least 12 characters.",
      );
    }
  }

  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool, { schema });
  try {
    const passwordHash = await hashPassword(password);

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
      let userId = existing?.id;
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
        userId = row.id;
      } else if (existing.role !== role) {
        await db
          .update(schema.users)
          .set({ role })
          .where(eq(schema.users.id, existing.id));
      }
      const [acct] = await db
        .select({ id: schema.accounts.id })
        .from(schema.accounts)
        .where(
          and(
            eq(schema.accounts.userId, userId!),
            eq(schema.accounts.providerId, "credential"),
          ),
        );
      if (!acct) {
        await db.insert(schema.accounts).values({
          userId: userId!,
          accountId: userId!,
          providerId: "credential",
          password: passwordHash,
        });
      }
      return !existing;
    }

    const adminNew = await ensureUser(adminEmail, "admin", "Admin", "User");
    const custNew = await ensureUser(
      "customer@pasabuy.local",
      "customer",
      "Demo",
      "Customer",
    );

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
          category: p.category,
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
      `Seed done. admin ${adminNew ? "created" : "exists"}, customer ${custNew ? "created" : "exists"}, products inserted: ${inserted}/${PRODUCTS.length}`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
