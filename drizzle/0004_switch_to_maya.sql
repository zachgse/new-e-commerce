ALTER TABLE "orders" DROP CONSTRAINT "orders_payment_method_check";--> statement-breakpoint
UPDATE "orders" SET "payment_method" = 'maya' WHERE "payment_method" = 'stripe';--> statement-breakpoint
ALTER TABLE "orders" RENAME COLUMN "stripe_session_id" TO "maya_checkout_id";--> statement-breakpoint
ALTER INDEX "orders_stripe_session_id_unique" RENAME TO "orders_maya_checkout_id_unique";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "maya_checkout_url" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_method_check" CHECK ("orders"."payment_method" in ('cod', 'maya'));
