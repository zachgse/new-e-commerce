# Pasabuy e-commerce — architecture & package plan

## Context
Fresh Next.js 16.4 + React 19.3 + Tailwind 4 scaffold (`app/`, no other code yet). Goal: e-commerce app with guest checkout (kept in localStorage), Google/Facebook login, a global cart, Stripe payments, and real-time admin notifications for new orders.

Pages: landing page (search, hero carousel, category slider, products), product listing with filters, product detail, per-user order tracking, and checkout. Site-wide: modals and motion effects.

## Key decisions

### 1. Firebase (Firestore) vs. your own WebSocket server → **Firestore**
- Next.js on Vercel/serverless can't keep WebSocket connections open, so a WS server would mean hosting a second service.
- Firestore `onSnapshot` gives live updates out of the box. It powers the **admin new-order feed** and the **customer order-tracking page**.
- Optional later: Firebase Cloud Messaging (push notifications) for when the tab is closed.
- **Cart does not need real-time.** It's one user's data, so keep it in client state plus localStorage. Stock is checked **on the server at checkout** (Firestore transaction).

### 2. Auth → **Firebase Auth** (not NextAuth/Auth.js)
- Google + Facebook providers are built in.
- **Guests:** Firebase **anonymous auth** gives a real `uid`. Later Google/FB sign-in uses `linkWithPopup()` to upgrade the same account, so orders carry over. Also store `guestOrderIds` + contact email in localStorage.
- Server side: exchange the ID token for a **session cookie** (`firebase-admin` `createSessionCookie`), read it in Server Components/Actions, guard `/admin`, `/account`, `/orders` in `proxy.ts` (Next 16 renamed `middleware.ts` → `proxy.ts`).
- Admin role = Firebase **custom claim** `admin: true`.

### 3. Cart state → **Zustand** (recommended over Redux)
- `persist` middleware writes to localStorage in one line, which covers guests.
- On login, merge the local cart into `users/{uid}.cart` in Firestore.

### 4. Payments → **Stripe Checkout (hosted)**
- Server Action creates a Checkout Session priced from Firestore (never trust client prices).
- Webhook `checkout.session.completed` → Firestore transaction: decrement stock, set order `paid`.

### 5. Search → **Firestore keyword array now, Algolia/Typesense later**
- Firestore has no full-text search. Each product stores `searchKeywords: string[]` (lowercase word prefixes of name/category/brand, generated when a product is saved).
- Query: `where("searchKeywords", "array-contains", term).limit(8)`. Good enough for a small catalog; swap for Algolia when the catalog or search needs grow. The search-bar UI stays the same.

### 6. Filters live in the URL → **nuqs**
- Category, price range, sort, and in-stock state are stored as URL query params (`?category=bags&min=500&max=2000&sort=price_asc`). Filtered pages can be shared and bookmarked, Back works, and the Server Component reads them via `searchParams` and queries Firestore.
- `nuqs` gives typed `useQueryState` hooks with built-in throttling, instead of hand-parsing `useSearchParams`.

## Features

### 1. Landing page: `app/(shop)/page.tsx` (Server Component shell)
**1a. Search bar:** `components/search/search-bar.tsx` (client)
- `useDebouncedCallback(fn, 500)` from `use-debounce`: the search fires 500 ms after the user stops typing, not on every keystroke.
- After the debounce, call the `searchProducts(term)` Server Action, which returns up to 8 suggestions. Show them in a dropdown (shadcn `Command`/`Popover`) with loading and empty states.
- Ignore stale responses by tracking the latest request id. Minimum 2 characters.
- Each debounced search also emits a `search` analytics event (Firebase Analytics `logEvent("search", { search_term })`) so you see what people look for.
- Enter → navigate to `/products?q=term`.

**1b. Hero image carousel:** `components/home/hero-carousel.tsx`
- shadcn `Carousel` (built on **Embla**) + `embla-carousel-autoplay`, with dots, arrows, swipe on mobile, and pause on hover.
- Slides come from a Firestore `banners` collection (image, title, CTA link, order, active) so admin can change them without a deploy.
- `next/image` with `priority` on the first slide only.

**1c. Featured category slider:** `components/home/category-slider.tsx`
- Same Embla carousel with `dragFree` and multiple slides per view (`basis-1/3 md:basis-1/6`).
- Data from `categories where featured == true`. Each card links to `/products?category=slug`.

**1d. Product section:** `components/product/product-grid.tsx` + `product-card.tsx`
- "Featured" / "New arrivals" grids from Server Component queries.
- Card: image, name, price, stock badge, quick "Add to cart" (Zustand + sonner toast), and a **Quick view modal** (see General).
- Fade-up on scroll with `motion` `whileInView`.

### 2. Product listing with filters: `app/(shop)/products/page.tsx`
- Sidebar (desktop) / `Sheet` drawer (mobile) with category checkboxes, a price range `Slider`, in-stock toggle, sort select (newest, price ↑/↓), plus `?q=` from search.
- Filters → URL via `nuqs` (`shallow: false` so the server re-renders). Grid shows a `Skeleton` fallback in `<Suspense>`.
- Pagination: Firestore cursor (`startAfter`) with a "Load more" button.
- ⚠️ Firestore needs **composite indexes** for combinations like `category ==` + `price range` + `orderBy`. Add them in `firestore.indexes.json` (the emulator/console error message gives the exact index link).
- **Product detail:** `products/[slug]/page.tsx` with image gallery (Embla thumbnails), quantity picker, add to cart, and related products. Use `generateMetadata` for SEO.

### 3. Order tracking: `app/(shop)/orders/page.tsx` + `orders/[id]/page.tsx`
- List: the user's orders (`where uid == auth.uid orderBy createdAt desc`). Works for anonymous guests too, since they have a uid. A guest on a new device can look up an order by order ID + email (Server Action checks both match).
- Detail: **live** `onSnapshot` on `orders/{id}` showing a status timeline/stepper (`pending → paid → purchased → shipped → delivered`, plus `cancelled`). Each step has a timestamp from a `statusHistory[]` array; the active step animates with motion.
- Courier + tracking number shown when admin adds them.
- Admin side: `admin/orders/[id]` lets the admin change status, which writes to `statusHistory` and updates the customer's page live.

### 4. Checkout system: `app/(shop)/checkout/page.tsx`
Steps (single page, motion-animated step transitions):
1. **Review cart:** items, qty edit, subtotal.
2. **Contact & shipping:** `react-hook-form` + `zod` form (name, email, phone, address, notes). Logged-in users get it prefilled; guests' details are saved to localStorage for next time.
3. **Pay:** `createCheckoutSession` Server Action re-validates the cart against Firestore prices/stock, creates a `pending` order, creates a Stripe Checkout Session (`metadata.orderId`), and redirects.
4. **Webhook:** `api/stripe/webhook/route.ts` verifies the signature, then a Firestore transaction decrements stock, sets status to `paid`, and appends to `statusHistory`. This fires the admin live feed.
5. **Success page** `checkout/success?session_id=`: clear the cart, save the order ID to localStorage, link to `/orders/{id}`. **Cancel** returns to checkout with the cart intact.
- Shipping fee: flat rate or a simple rule in a `settings/shipping` doc, passed as a Stripe `shipping_options` line.

### 5. Admin dashboard: `app/admin/page.tsx`
Protected by the `admin` custom claim: checked in `proxy.ts` and again in `app/admin/layout.tsx` (server). The layout has a sidebar (Dashboard, Orders, Products, Banners, Categories).

**KPI cards (top row):**
- **Total sales:** sum of `total` over orders with status `paid | purchased | shipped | delivered`. Firestore **aggregation query** `sum("total")` via admin SDK: one read, no download of all orders.
- **Total orders:** `count()` aggregation, plus a pending-orders count.
- **Total users:** `count()` on `users where isAnonymous == false` (registered), with guests shown as a secondary number.
- **Average order value:** sales ÷ paid orders.
- Each card shows the % change vs. the previous period. A date-range select (7d / 30d / 90d / all) applies to everything on the page through a `?range=` URL param.

**Charts:** shadcn `chart` component (built on **Recharts**), themed with your Tailwind colors.
- **Sales over time:** area/line chart, revenue per day.
- **Orders by status:** donut/pie (pending, paid, shipped, delivered, cancelled).
- **Top products:** horizontal bar chart, units sold.
- **Data source:** don't scan every order on each page load. Keep pre-aggregated docs `stats/daily_{YYYY-MM-DD}` = `{ revenue, orders, units: {productId: n} }`, updated with `FieldValue.increment()` inside the same Stripe-webhook transaction that marks an order paid (and reversed on cancel/refund). The chart reads ~30–90 small docs.

**Orders table (with status per order):**
- shadcn **data-table** (TanStack Table) columns: order #, customer, date, items, total, **status badge** (color per status), actions.
- Filter by status tabs (All / Pending / Paid / Shipped / Delivered / Cancelled), search by order ID or email, cursor pagination.
- **Live:** the "latest orders" list uses `onSnapshot`. A new paid order slides in with a toast and sound, as in the original real-time requirement.
- Row actions: view details (opens a `Sheet` with items, address and timeline), **change status** (`Select` + confirm, then appends to `statusHistory` and the customer's tracking page updates live), add courier/tracking number.
- Full page at `admin/orders` uses the same table with more filters; the dashboard shows the latest 10.

### 6. Admin product module: `app/admin/products/page.tsx`
**List page (a real page, not a modal):**
- Data table with thumbnail, name, category, price, stock (red badge when low), status (active/draft), updated date, and a row actions menu.
- **Search:** same 500 ms debounced input as the storefront, matching against `searchKeywords`. Filter by category and status.
- **Pagination:** state in the URL (`?q=&page=&category=`) via nuqs. Firestore cursor pagination (`orderBy(createdAt).startAfter(lastDoc).limit(20)`) with Prev/Next. `count()` aggregation shows "Page 2 of 7 · 134 products".
- Server Component fetches the page; client components handle the modals.

**CRUD via modals** (shadcn `Dialog` + `react-hook-form` + `zod`; one shared `ProductForm` for create and edit):
- **Create:** "Add product" button opens the modal. Fields: name, slug (auto from name, editable), description, price, compare-at price, stock, category (select), featured toggle, active/draft, and images.
- **Images:** upload to **Firebase Storage** (`products/{id}/{file}`) with drag-drop, preview, progress, reorder, remove, and client-side resize before upload. Store the download URLs in `images[]`.
- **Edit:** row action opens the same modal prefilled.
- **Delete:** `AlertDialog` confirm. It's a **soft delete** (`active=false, deletedAt`) because past orders reference the product; hard-delete only drafts with no orders.
- **Quick inline actions:** toggle active and adjust stock from the row menu without opening the full modal.
- All writes go through Server Actions (`actions/admin/products.ts`) that verify the admin claim, validate with the same zod schema, regenerate `searchKeywords`, and call `revalidatePath` for the storefront pages. On success: close the modal, show a toast, refresh the list.
- Reuse the same pattern for **Categories** and **Banners** management (smaller forms, same modal + table approach).

### General
**Modals:** shadcn `Dialog` (Radix) for accessible focus trapping, Esc to close, and scroll lock. Use cases:
- Login modal (Google / Facebook / continue as guest), opened from anywhere via a small Zustand `ui` store.
- Product quick view. Optionally use Next **intercepting + parallel routes** (`@modal/(.)products/[slug]`) so the modal has a real URL and refresh shows the full page.
- Confirm dialogs (`AlertDialog`) for removing a cart item, cancelling an order, and admin actions.
- Cart as a slide-in `Sheet` drawer.

**Motion effects:** `motion` package (the current name of Framer Motion; import from `motion/react`).
- Page/section fade-up on scroll (`whileInView`), staggered product grid, card hover lift.
- Add to cart: cart icon badge bounce. Optionally the product image flies to the cart.
- `AnimatePresence` for modal/drawer, checkout step transitions, and order-timeline steps.
- Respect `prefers-reduced-motion` (`useReducedMotion`).
- Wrap in a small set of reusable components (`<FadeIn>`, `<Stagger>`) so effects stay consistent.

## Packages (updated)

**Runtime**
| Package | Why |
|---|---|
| `firebase` | Client SDK: Auth, Firestore listeners, Analytics (search events) |
| `firebase-admin` | Server: session cookies, trusted writes, custom claims |
| `zustand` | Cart + UI state (login modal, cart drawer), localStorage persist |
| `stripe` | Server: Checkout Sessions, webhook verification |
| `zod` | Validate forms, Server Action inputs, env vars |
| `react-hook-form` + `@hookform/resolvers` | Checkout & admin forms |
| `nuqs` | Type-safe URL state for filters/search |
| `use-debounce` | 500 ms debounced search |
| `motion` | Animations (formerly framer-motion) |
| `embla-carousel-react` + `embla-carousel-autoplay` | Hero carousel, category slider, product gallery |
| `sonner` | Toasts |
| `date-fns` | Order dates/timeline formatting, chart date buckets |
| `recharts` | Admin charts (installed by `shadcn add chart`) |
| `@tanstack/react-table` | Admin orders & products data tables |
| `react-dropzone` | Drag-drop product image upload |
| `browser-image-compression` | Resize/compress images before upload to Storage |
| `server-only` | Keep admin/Stripe secrets out of client bundles |

Dropped `@stripe/stripe-js`: redirecting to the Checkout URL from the Server Action is enough.

**UI:** `npx shadcn@latest init`, then add components:
`button card input dialog alert-dialog sheet carousel command popover slider checkbox select badge skeleton form separator tabs chart table dropdown-menu pagination switch textarea sidebar`.
(Pulls in Radix, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`. `carousel` also brings Embla.)

**Dev:** `firebase-tools` (emulators, rules, indexes), Stripe CLI (binary), optional `vitest` + `@testing-library/react`.

```
npm i firebase firebase-admin zustand stripe zod react-hook-form @hookform/resolvers nuqs use-debounce motion embla-carousel-react embla-carousel-autoplay sonner date-fns server-only @tanstack/react-table react-dropzone browser-image-compression
npm i -D firebase-tools
npx shadcn@latest init
npx shadcn@latest add button card input dialog alert-dialog sheet carousel command popover slider checkbox select badge skeleton form separator tabs chart table dropdown-menu pagination switch textarea sidebar
```

## Proposed structure
```
app/
  layout.tsx                         # NuqsAdapter, Toaster, header, cart Sheet, login Dialog
  (shop)/page.tsx                    # landing
  (shop)/products/page.tsx           # listing + filters
  (shop)/products/[slug]/page.tsx    # detail
  (shop)/@modal/(.)products/[slug]/page.tsx   # quick-view modal (optional)
  (shop)/checkout/page.tsx, checkout/success/page.tsx
  (shop)/orders/page.tsx, orders/[id]/page.tsx
  account/page.tsx
  admin/layout.tsx                   # claim check + sidebar
  admin/page.tsx                     # dashboard: KPIs, charts, latest orders
  admin/orders/page.tsx, admin/orders/[id]/page.tsx
  admin/products/page.tsx            # searchable, paginated table; CRUD modals
  admin/categories/page.tsx, admin/banners/page.tsx
  api/stripe/webhook/route.ts
  actions/search.ts, checkout.ts, auth.ts, orders.ts
  actions/admin/products.ts, orders.ts, stats.ts
components/
  ui/                                # shadcn
  home/hero-carousel.tsx, category-slider.tsx
  search/search-bar.tsx
  product/product-card.tsx, product-grid.tsx, filters.tsx, quick-view.tsx
  checkout/steps/*.tsx
  orders/status-timeline.tsx, orders/status-badge.tsx
  admin/kpi-card.tsx, sales-chart.tsx, status-pie.tsx, top-products-chart.tsx
  admin/data-table.tsx               # generic TanStack table (shared by orders & products)
  admin/orders-table.tsx, order-detail-sheet.tsx
  admin/products-table.tsx, product-form-dialog.tsx, delete-product-dialog.tsx, image-uploader.tsx
  motion/fade-in.tsx, stagger.tsx
lib/
  firebase/client.ts, firebase/admin.ts (server-only)
  stripe.ts (server-only), session.ts
  search-keywords.ts                 # builds searchKeywords[] from product fields
  search-params.ts                   # nuqs parsers shared by server + client
store/cart.ts, store/ui.ts
proxy.ts
firestore.rules, firestore.indexes.json
```

## Firestore data model
- `products/{id}`: name, slug, description, price (int cents), compareAtPrice, stock, images[], categoryId, featured, active, searchKeywords[], createdAt, updatedAt, deletedAt
- `categories/{id}`: name, slug, image, featured, order
- `banners/{id}`: image, title, subtitle, ctaHref, order, active
- `orders/{id}`: uid, email, contact{name,phone,address}, items[{productId,name,price,qty,image}], subtotal, shippingFee, total, status, statusHistory[{status,at,note}], courier, trackingNo, stripeSessionId, createdAt
- `users/{uid}`: displayName, email, isAnonymous, savedAddress, cart[], createdAt
- `stats/daily_{YYYY-MM-DD}`: revenue, orders, units{productId: n}, updated atomically by the webhook (admin read-only)
- `settings/shipping`: flatFee, freeAbove

## Build order
1. Install packages, shadcn init, Firebase project + emulators, `lib/firebase/*`, env vars
2. Layout shell: header, `NuqsAdapter`, Toaster, motion helpers, cart Sheet, login Dialog
3. Data model + seed script (products, categories, banners) + keyword generator
4. Landing page: hero carousel → category slider → product grid → search bar (debounced)
5. Product listing with filters + indexes; product detail + quick-view modal
6. Zustand cart + cart drawer
7. Auth: anonymous, Google/FB link, session cookie, `proxy.ts`
8. Checkout steps + Stripe session + webhook + success/cancel
9. Order tracking (list, live detail timeline, guest lookup)
10. Admin shell: layout + claim guard + sidebar, generic data-table
11. Admin product module: paginated/searchable table, create/edit modal with image upload, soft delete (do this early if you want real products instead of seed data)
12. Admin dashboard: KPI aggregations, `stats/daily_*` writes in the webhook, charts, live orders table with status changes
13. Categories & banners management (same modal pattern)
14. Security rules + Storage rules + indexes deploy, reduced-motion & accessibility pass

## Verification
- `firebase emulators:start` + `npm run dev` + `stripe listen --forward-to localhost:3000/api/stripe/webhook`
- Search: typing "ba" quickly fires **one** request ~500 ms after the last keystroke (check the Network tab); analytics event logged
- Carousel autoplays, swipes on mobile, pauses on hover; category slider drags
- Filters: change category/price/sort; URL updates; refresh and Back keep the filters
- Guest checkout with `4242 4242 4242 4242`: order flips to `paid`; admin feed shows it live; `/orders/{id}` timeline updates live when admin changes status
- Sign in with Google as that guest; previous orders still listed
- Modals: Esc closes, focus returns, quick-view URL refresh shows the full page
- OS "reduce motion" on: animations are minimal
- Reading another user's order from the client is rejected by security rules
- Admin dashboard: after 3 test purchases, total sales / orders match the Stripe dashboard; today's point appears on the sales chart; status pie updates after a status change
- Non-admin user visiting `/admin` is redirected; calling an admin Server Action directly returns "unauthorized"
- Products: create with 2 images, then it appears in the table and on the storefront; edit price, then the storefront updates; delete, then it's hidden from the storefront but old orders still show it
- Product table: search "bag" (debounced), page 2 → 3 → back, refresh keeps `?q=&page=`
