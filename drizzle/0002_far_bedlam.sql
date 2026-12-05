CREATE TABLE "admin_assistant_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" uuid NOT NULL,
	"kind" varchar(40) NOT NULL,
	"status" varchar(20) DEFAULT 'proposed' NOT NULL,
	"request_text" text NOT NULL,
	"summary" text NOT NULL,
	"rows" jsonb NOT NULL,
	"results" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "admin_assistant_actions_kind_check" CHECK ("admin_assistant_actions"."kind" in ('create_category', 'update_category', 'set_category_status', 'create_product', 'update_product', 'set_product_status', 'set_order_status', 'cancel_orders', 'set_cod_payment_status')),
	CONSTRAINT "admin_assistant_actions_status_check" CHECK ("admin_assistant_actions"."status" in ('proposed', 'executing', 'completed', 'cancelled', 'expired')),
	CONSTRAINT "admin_assistant_actions_request_text_check" CHECK (char_length("admin_assistant_actions"."request_text") <= 1000),
	CONSTRAINT "admin_assistant_actions_rows_check" CHECK (case when jsonb_typeof("admin_assistant_actions"."rows") = 'array' then jsonb_array_length("admin_assistant_actions"."rows") between 1 and 50 else false end),
	CONSTRAINT "admin_assistant_actions_confirmed_check" CHECK ("admin_assistant_actions"."status" not in ('executing', 'completed') or "admin_assistant_actions"."confirmed_at" is not null),
	CONSTRAINT "admin_assistant_actions_completed_check" CHECK (("admin_assistant_actions"."status" = 'completed') = ("admin_assistant_actions"."completed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "admin_assistant_actions" ADD CONSTRAINT "admin_assistant_actions_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_assistant_actions_admin_created_idx" ON "admin_assistant_actions" USING btree ("admin_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_assistant_actions_status_idx" ON "admin_assistant_actions" USING btree ("status");