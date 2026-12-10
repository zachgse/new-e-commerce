# Product Requirements

## 1. Product Overview

The application is a product, inventory, and order management system. It
allows administrators to manage products, users, and customer orders,
while customers can browse available products and place orders.

This document defines the initial functional and non-functional
requirements. Items explicitly marked **To Confirm** must be clarified
before implementation rather than assumed.

## 2. User Roles

### Administrator

An administrator can: - Access administrative pages. - Create, view,
update, and archive products. - Manage product stock and product
status. - View customer accounts. - Manage permitted user roles and
statuses. - View and process orders. - Update order statuses according
to allowed transitions.

### Customer

A customer can: - Access the customer-facing product catalogue. - View
active products and product details. - Place orders for available
products. - View their own orders and order details. - Provide
delivery/contact information during checkout.

Customers must not access another customer's private order information
or administrative functions.

## 3. Functional Requirements

### 3.1 Authentication and Authorization

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  AUTH-01                 The application must    Must
                          identify authenticated  
                          users through Google or 
                          Facebook OAuth sign-in. 

  AUTH-02                 The application must    Must
                          distinguish             
                          administrators from     
                          customers.              

  AUTH-03                 Administrative pages    Must
                          and actions must be     
                          restricted to           
                          administrators.         

  AUTH-04                 Customers must only     Must
                          access their own order  
                          information.            

  AUTH-05                 Authorization must be   Must
                          enforced on the server, 
                          not only by hiding UI   
                          elements.               

  AUTH-06                 The application must    Must
                          not store customer
                          passwords (OAuth only);
                          only admins may have a
                          seeded password, used
                          on /admin-login.
  -----------------------------------------------------------------------

Customer sign-in is Google or Facebook OAuth only (decision D3); there is
no customer email/password form and no sign-up, verification or reset.
Admins may additionally sign in with a seeded email+password on the
separate /admin-login route; the server rejects password sign-in for
any non-admin or inactive user. Account linking by email trusts Google only, so
Facebook cannot sign in to an existing account. Admins can also
use Google; guest checkout is unchanged.

### 3.2 Product Management

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  PROD-01                 Administrators must be  Must
                          able to create          
                          products.               

  PROD-02                 Administrators must be  Must
                          able to view product    
                          details.                

  PROD-03                 Administrators must be  Must
                          able to update product  
                          information.            

  PROD-04                 Administrators must be  Must
                          able to archive or      
                          deactivate products.    

  PROD-05                 A product must store an Must
                          image reference, name,  
                          description, category,  
                          stock, amount, and      
                          status.                 

  PROD-06                 Product stock must be a Must
                          non-negative integer.   

  PROD-07                 Product amount must be  Must
                          a non-negative monetary 
                          value.                  

  PROD-08                 Administrators must be  Should
                          able to search and      
                          filter products.        

  PROD-09                 Customers must only be  Must
                          able to purchase active 
                          products.               

  PROD-10                 Product images must be  Must
                          stored in file/object   
                          storage; the database   
                          stores the image URL or 
                          path.                   
  -----------------------------------------------------------------------

**Product status values** - `active` -- visible and available for
purchase when stock is sufficient. - `inactive` -- retained in the
system but unavailable for purchase. - `archived` -- no longer offered;
retained for historical references.

### 3.2.1 Category Management

Decided in decisions.md D9. Categories are admin-managed rows; a product
has exactly one category.

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  CAT-01                  Administrators must be  Must
                          able to create and edit 
                          categories (name, slug, 
                          description, status).   

  CAT-02                  A category name is      Must
                          trimmed, 1-100          
                          characters, and unique  
                          regardless of letter    
                          case; a duplicate gets  
                          a field error.          

  CAT-03                  The slug is optional;   Must
                          when blank it is        
                          generated from the name 
                          with a numeric suffix   
                          if taken. An explicit   
                          slug must be lowercase  
                          kebab-case and unique.  

  CAT-04                  Category status is      Must
                          `active`, `inactive`,   
                          or `archived`.          
                          Administrators can      
                          activate, deactivate,   
                          and archive.            

  CAT-05                  Categories are never    Must
                          hard-deleted.           

  CAT-06                  Archiving is rejected   Must
                          while any non-archived  
                          product uses the        
                          category; the error     
                          names the product       
                          count. Conversely, a    
                          product in an archived  
                          category cannot be set  
                          to active/inactive      
                          (status change or       
                          edit) until it moves to 
                          another category or the 
                          category is restored;   
                          archiving a product is  
                          always allowed.         

  CAT-07                  All category writes are Must
                          authenticated,          
                          authorized (admin only) 
                          and validated on the    
                          server, and expire the  
                          storefront caches.      

  CAT-08                  The admin list shows    Should
                          name, slug, status,     
                          product count (not      
                          archived) and updated   
                          date, with search by    
                          name/slug and a status  
                          filter.                 

  CAT-09                  A product must have a   Must
                          category. The server    
                          rejects a missing or    
                          unknown category, and a 
                          non-active one unless   
                          it is the product's     
                          unchanged current       
                          category. The product   
                          form offers active      
                          categories (plus the    
                          current one, labeled    
                          with its status).       

  CAT-10                  Customers only see      Must
                          products whose category 
                          is `active` (in        
                          addition to PROD-09 and 
                          the stock rule): lists, 
                          search, related,        
                          trending, product       
                          detail (404 otherwise)  
                          and category counts.    

  CAT-11                  Storefront category     Must
                          filters and tiles list  
                          only active categories  
                          with visible products   
                          and link by slug.       
                          `?category=` is matched 
                          by slug first, then by  
                          case-insensitive name.  
  -----------------------------------------------------------------------

### 3.3 User Management

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  USER-01                 The system must store a Must
                          user's first name, last 
                          name, email, phone,     
                          role, and status.       

  USER-02                 Each user must have a   Must
                          unique email address.   

  USER-03                 The system must support Must
                          `admin` and `customer`  
                          roles.                  

  USER-04                 Administrators must be  Must
                          able to view user       
                          records.                

  USER-05                 Administrators may      Should
                          activate or deactivate  
                          users.                  

  USER-06                 Only authorized         Must
                          administrators may      
                          change user roles.      

  USER-07                 A user must not be able Must
                          to grant themselves     
                          administrator access.   
  -----------------------------------------------------------------------

### 3.4 Order Management

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  ORD-01                  An authenticated        Must
                          customer must be able   
                          to place an order       
                          containing one or more  
                          products.               

  ORD-02                  Each order must have a  Must
                          unique human-readable   
                          order number.           

  ORD-03                  Each order must be      Must
                          associated with the     
                          customer who placed it. 

  ORD-04                  Each order must contain Must
                          one or more order       
                          items.                  

  ORD-05                  Each order item must    Must
                          record product,         
                          quantity, unit price,   
                          and line total.         

  ORD-06                  Order items must        Must
                          preserve product name,  
                          image, and unit price   
                          at purchase time.       

  ORD-07                  The order must store    Must
                          subtotal, shipping fee, 
                          discount amount, and    
                          total amount.           

  ORD-08                  The order must preserve Must
                          recipient name, phone,  
                          and shipping address.   

  ORD-09                  Customers must be able  Must
                          to view their own order 
                          history and order       
                          details.                

  ORD-10                  Administrators must be  Must
                          able to view and filter 
                          all orders.             

  ORD-11                  Administrators must be  Must
                          able to update order    
                          status through          
                          permitted transitions.  

  ORD-12                  Order status and        Must
                          payment status must be  
                          tracked separately.     

  ORD-13                  The server must         Must
                          calculate prices and    
                          totals using trusted    
                          product data.           
  -----------------------------------------------------------------------

**Order status values** - `pending` - `processing` - `shipped` -
`delivered` - `cancelled`

**Payment status values** - `unpaid` - `paid` - `failed` - `refunded` -
`partially_refunded`

The application must not treat an order as paid solely because the
client reports a successful payment. Payment confirmation must come from
a trusted payment process or an authorized administrative action. For
Maya (D4) the trusted process is a server-to-Maya fetch of the payment by
order reference; webhook bodies and browser redirects are never trusted.

### 3.5 Inventory

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  INV-01                  The system must track   Must
                          available stock for     
                          each product.           

  INV-02                  The system must verify  Must
                          product status and      
                          available stock before  
                          accepting an order.     

  INV-03                  The system must deduct  Must
                          stock according to the  
                          defined order           
                          acceptance policy.      

  INV-04                  Order creation and      Must
                          stock deduction must be 
                          performed atomically.   

  INV-05                  The system must prevent Must
                          stock from becoming     
                          negative.               

  INV-06                  Stock must only be      Must
                          restored on             
                          cancellation if it was  
                          previously deducted.    

  INV-07                  Repeated cancellation   Must
                          requests must not       
                          restore stock more than 
                          once.                   
  -----------------------------------------------------------------------

### 3.6 Admin Assistant

Added 2026-12-05 (decision D14). Approved scope: these bounded reports are
not "advanced analytics" (§8).

| ID | Requirement | Priority | Phase |
|---|---|---|---|
| AI-01 | The admin assistant endpoint must authenticate and authorize an active admin on every request, and must be separate from the public shopping assistant endpoint. | Must | 1 |
| AI-02 | The assistant panel must be available on every admin page and hidden when the AI provider is not configured. | Must | 1 |
| AI-03 | The endpoint must be rate limited per admin user, validate and size-limit its input, and cap tool rounds and output length. | Must | 1 |
| AI-04 | Reports must come from a fixed set of server-defined tools (sales by date range, top products, low stock, orders by status and payment method, order lookup). The model must not run arbitrary queries. | Must | 1 |
| AI-05 | Tables and CSV exports must be built from tool results, not from text the model generates. | Must | 1 |
| AI-06 | Customer email, phone and address must never be sent to the AI provider. | Must | 1 |
| AI-07 | Date-based reports, the dashboard KPIs and the daily sales chart must use Asia/Manila day boundaries. | Must | 1 |
| AI-08 | The assistant must never change data without an explicit admin confirmation of a server-stored proposal. | Must | 2 |
| AI-09 | A proposal must be confirmable only by the admin who created it, within 10 minutes, and only once. | Must | 2 |
| AI-10 | Confirmed changes must run through the same services and rules as the admin forms (validation, status transitions, stock rules, cache invalidation). | Must | 2 |
| AI-11 | Each proposal row must record the values it expects to find: the "from" value of every field it changes, plus stock and status. A row whose recorded values changed since the proposal must be refused, not applied. Fields the proposal does not change are never overwritten: they are written back only as checked under the same row lock, so a concurrent edit to them is kept and does not block the row. | Must | 2 |
| AI-12 | Allowed writes: categories (create, edit, change status); products (create as inactive, edit price, stock, category, description, change status); orders (change status, cancel, payment status for COD orders only). User roles and status, Maya payment status and images must not be writable. | Must | 2 |
| AI-13 | Batch proposals must allow at most 50 rows. The admin may exclude rows before confirming, and each row is applied independently with a per-row result. | Must | 2 |
| AI-14 | When a reference matches more than one record, the assistant must ask the admin to choose and must not guess. | Must | 2 |
| AI-15 | Every proposal, its confirmation and per-row results must be recorded in an audit table. | Must | 2 |


### 3.7 Admin Audit Log

Added 2026-12-05 (decision D15).

| ID | Requirement | Priority | Phase |
|---|---|---|---|
| AUDIT-01 | Every successful admin write (products, categories, orders, users, assistant proposal confirm/cancel) must create one audit entry. Idempotent no-ops create none. | Must | 1 |
| AUDIT-02 | The audit entry must be written in the same database transaction as the change it records. If the entry cannot be written, the change must roll back. | Must | 1 |
| AUDIT-03 | An entry must record the acting admin (id and email snapshot), action, entity type and id, a label snapshot, the changed fields with old and new values, optional note or reason, source (form or assistant, with proposal id), and the time. | Must | 1 |
| AUDIT-04 | Audit entries are append-only: the application must expose no update or delete path for them. | Must | 1 |
| AUDIT-05 | Audit entries must never contain passwords, tokens, or customer phone numbers or addresses. Long text values must be truncated. | Must | 1 |
| AUDIT-06 | Admins must be able to view the audit log at `/admin/audit-log`, newest first, filtered by admin, entity type, action and date range (Asia/Manila days), with pagination. Only active admins can view it. | Must | 1 |

## 4. Core Workflows

### 4.1 Administrator creates a product

1.  Administrator opens product management.
2.  Administrator selects create product.
3.  Administrator enters product information and selects an image.
4.  The application validates the fields and uploads the image.
5.  The server creates the product record using the image URL/path.
6.  The product appears in the product list.

### 4.2 Customer places an order

1.  Customer browses active products.
2.  Customer selects products and quantities.
3.  Customer provides recipient and shipping information.
4.  The server validates the customer, products, quantities, and current
    stock.
5.  The server calculates the order totals.
6.  The system creates the order and order items and updates stock
    atomically.
7.  The customer receives an order confirmation and can view the order.

### 4.3 Administrator processes an order

1.  Administrator opens the order list.
2.  Administrator selects an order.
3.  Administrator reviews customer, item, shipping, and payment
    information.
4.  Administrator updates the order status to a permitted next status.
5.  The system saves the update and reflects it in the order details.

### 4.4 Administrator cancels an order

1.  Administrator opens an eligible order.
2.  Administrator requests cancellation.
3.  The server verifies that cancellation is allowed.
4.  The system changes the order status.
5.  The system restores stock only if the order previously deducted it.
6.  The operation is protected against duplicate restoration.

## 5. Business Rules

-   Product stock cannot be negative.
-   Product amount cannot be negative.
-   Only active products can be purchased.
-   Product prices must be read from trusted server-side data during
    checkout.
-   Order item unit prices are immutable purchase-time snapshots.
-   Order totals must be calculated by the server.
-   A customer can only view their own orders.
-   Only administrators can manage products, users, and all orders.
-   Order status and payment status are independent.
-   Historical orders and order items must be retained.
-   Product deletion must not break historical order records.
-   Inventory changes must be transactional and safe against retries.

## 6. Non-Functional Requirements

  -----------------------------------------------------------------------
  ID                                  Requirement
  ----------------------------------- -----------------------------------
  NFR-01                              The application must be responsive
                                      on desktop, tablet, and mobile
                                      screens.

  NFR-02                              The application must provide clear
                                      loading, empty, success, and error
                                      states.

  NFR-03                              All server-side inputs must be
                                      validated.

  NFR-04                              Sensitive credentials and secrets
                                      must not be exposed to the browser.

  NFR-05                              Database operations must preserve
                                      referential integrity.

  NFR-06                              Order creation and inventory
                                      updates must be consistent under
                                      concurrent requests.

  NFR-07                              Common product and order queries
                                      must be indexed appropriately.

  NFR-08                              The UI must use accessible labels,
                                      keyboard-operable controls, and
                                      meaningful feedback.

  NFR-09                              Unexpected errors must be logged
                                      without exposing sensitive
                                      implementation details to users.

  NFR-10                              Dates must be stored consistently
                                      and displayed in the user's
                                      appropriate timezone.
  -----------------------------------------------------------------------

## 7. Acceptance Criteria

The initial application is acceptable when:

-   An administrator can create, edit, list, and archive products.
-   Product fields and constraints match `database.md`.
-   Customers can browse active products.
-   An authenticated customer can place an order with multiple products.
-   The server validates stock and calculates the final amount.
-   Orders and order items are saved with historical product/price
    snapshots.
-   Inventory is updated safely and cannot become negative.
-   Customers can view only their own orders.
-   Administrators can view and process orders.
-   User roles and protected operations are enforced server-side.
-   Core workflows have automated or documented tests.
-   The application passes type checking, linting, and production build.

## 8. Out of Scope for the Initial Release

Unless explicitly approved, do not implement: - Product variants (size,
color, etc.). - Multiple warehouses. - Supplier management and purchase
orders. - Loyalty points. - Coupons and advanced promotions. - Returns
and exchanges. - Partial fulfilment. - Advanced analytics. -
Multi-currency pricing. - Automated tax calculation. - Multiple payment
gateways.

## 9. Decisions To Confirm

> **Resolved 2026-12-01.** See `docs/decisions.md` for the confirmed answers.

These decisions affect implementation and must be confirmed against the
existing project plan:

1.  **Application model:** Is this an admin-only inventory/order
    dashboard, a customer-facing online store, or both?
2.  **Database provider:** Which relational database is being used (for
    example, PostgreSQL or MySQL), and which ORM/query layer is
    approved?
3.  **Authentication:** Which authentication provider should be used?
4.  **Payments:** Will customers pay online, pay on delivery, or will
    administrators record payments manually?
5.  **Shipping:** Is shipping handled manually, or is a courier
    integration required?
6.  **Checkout policy:** At what exact point should stock be deducted
    (order submission, payment confirmation, or administrator approval)?

Do not invent answers to these decisions. Keep the implementation
modular so they can be resolved without rewriting unrelated features.
