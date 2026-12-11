# UI/UX Specification

## 1. Overview

### Purpose
Define the visual structure and user experience
of the Pasabuy e-commerce application.

### Design Goals
- Simple and intuitive shopping experience.
- Easy product discovery.
- Minimal and clean interface.
- Consistent experience across devices.
- Mobile first fully responsive User Interface.

## 2. Global Layout

### Color scheme
- Primary color: white
- Secondary color:  #7F534B

### Text colors
- Use black on primary color backgrounds
- Use white on secondary color backgrounds

### Header
- Left: logo
- Middle: Searchbar
- Right: Cart & Login/Logout
- Fixed-top

### Footer
- Secondary color as a background 
- 3 column aligned center 
- Social media links
- Contact information

### Global elements
- Toast notifications
- Modal dialogs and confirmations
- State indicators (Loading,Error,Success,Empty)

### Buttons
- Background color is secondary color
- rounded-md 
- Add icons beside text
- Hovers as cursor pointer

## 3. Pages

### 3.1 Homepage

Route: /

#### Layout
- Header
- Hero carousel
- Trending products
- Category slider
- Big banner follow us 
- Track your order section
- Footer

#### Header
- Only in this specific route, apply a transition from a transparent background to color white after 30px scroll from top

#### Hero carousel
- Full-width banner
- Four picture slides
- Previous/next controls
- Page indicator (small rectangular appearance)
- Autoplay
- Smooth transition

#### Trending products 
- 4 column 2 row layout of products 
- Product card display (borderless)
    - Product image
    - Product name
    - Product price
- Add a load more/view more to see all products at the bottom of the section

#### Category slider
- Horizontal category slider
- Category image and name
- Moves the slider per 1 (remove 1, append new 1)

#### Big banner
- Section is titled "Follow us on instagram"
- Full width image banner

#### Track your order section
- Section title with small description below (for guest checkouts)
- Order number input with a "Find order" button beside
- Submitting opens `/orders/track/[orderNumber]`: status, payment, items, totals, and timeline only (no name, phone, address, email, or notes, since order numbers are sequential). Full details still need order number + email at `/orders/lookup`

### 3.2 Product listing

Route: /products

#### Layout
- Header
- Breadcrumb
- Search/filter section
- Product grid
- Pagination 
- Footer

#### Filters
- Category
- Price range
- Availability
- Sorting

#### Interactions
- Filters update the product results.
- Filter selections persist in URL parameters.
- Clicking a product opens its detail page.

### 3.3 Product Details

Route: /products/[slug]

#### Layout
- Product image gallery.
- Product information.
- Price.
- Stock availability.
- Quantity selector.
- Add to cart.
- Related products.

### 3.4 Checkout

Route: /checkout

#### Steps
1. Review cart.
2. Contact and shipping information.
3. Payment.
4. Order confirmation.

#### Interactions
- Update item quantities.
- Remove cart items.
- Validate shipping information.
- Shipping address (step 2): Region, Province / independent city (grouped as "Provinces" and "Independent cities"), City / municipality and Barangay selects (PSGC, D19), then a "Specific address" textbox (house/unit number, street, building or landmark, postal code). Two columns from `sm`, one on mobile; no region or province is preselected. Each level is disabled until its parent is chosen, and changing a level clears the levels below it. A province-level entry with a single city (e.g. City of Makati) selects that city automatically. Lists load from `/api/locations`; the select shows a loading state, a failed load shows an inline error with a Retry button, and every unselected level shows its own error on Continue. The review step shows the full composed address ("Specific address", then "Brgy. X, City, Province, Region").
- Redirect to Maya Checkout (payment option "Maya (card / e-wallet)": redirected to Maya to pay securely, order held for 1 hour).

### 3.5 Order Tracking

Route: /orders/[id]

#### Layout
- Order information.
- Order items.
- Payment information.
- Shipping information.
- Order status timeline.

#### Interactions
- Real-time status updates.
- Display courier and tracking number.

### 3.6 Admin Dashboard

Route: /admin

#### Layout
- Sidebar navigation.
- Dashboard header.
- KPI cards.
- Sales charts.
- Recent orders.

### 3.7 Admin Categories

Route: /admin/categories (sidebar item "Categories", after Products)

#### Layout
- Data table: name (with description), slug, status badge, product count
  (non-archived), updated date, row actions. Sortable columns, client-side
  paging.
- Filters: search by name/slug, status.
- "New category" button opens a modal form (name, slug, description,
  status). Slug is optional and generated from the name when blank.
- Row actions: Edit, Activate/Deactivate, Archive (with confirmation),
  Restore. No delete.

#### States
- Empty ("No categories yet"), no matches, loading skeleton, error boundary.
- Field errors inline (duplicate name or slug). Archiving a category that
  still has non-archived products shows the server error as a toast
  (e.g. "Cannot archive "Snacks": 3 products still use it...").

#### Storefront effect
- Inactive or archived categories disappear from category tiles and filters,
  and their products are hidden. The product form lists active categories
  only (plus the product's current one, labeled e.g. "Snacks (inactive)").

## 4. Reusable UI Components

### Product Card
- Product image.
- Product name.
- Price.
- Stock indicator.
- Add to cart action.

### Product Grid
- Responsive grid layout.
- Loading skeleton.
- Empty state.

### Modal Dialog
- Overlay background.
- Close button.
- Esc key support.
- Responsive sizing.

### Cart Drawer
- Slide-in panel.
- Cart items.
- Quantity controls.
- Subtotal.
- Checkout action.

## 5. Interaction Guidelines

### Navigation
- Use Next.js navigation.
- Maintain appropriate active states.

### Modals
- Support keyboard navigation.
- Close on Escape.
- Prevent background interaction.

### Animations
- Use consistent transitions.
- Respect reduced-motion preferences.

## 6. Responsive Behavior

### Mobile
- Collapsible navigation.
- Single or two-column product grid.
- Filter drawer.
- Full-width checkout forms.

### Tablet
- Adaptive product grid.
- Responsive navigation.

### Desktop
- Full navigation.
- Sidebar filters.
- Multi-column product grid.

## 7. UI States

Every data-driven component should account for:

- Default state.
- Loading state.
- Empty state.
- Error state.
- Success state.
- Disabled state.