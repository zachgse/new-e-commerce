ALTER TABLE "orders" ADD COLUMN "courier" varchar(30);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tracking_number" varchar(50);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tracking_check" CHECK (("orders"."tracking_number" is null) = ("orders"."courier" is null));