CREATE TABLE "admin_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_email" varchar(255) NOT NULL,
	"action" varchar(40) NOT NULL,
	"entity_type" varchar(30) NOT NULL,
	"entity_id" uuid NOT NULL,
	"entity_label" varchar(255) DEFAULT '' NOT NULL,
	"changes" jsonb,
	"metadata" jsonb,
	"source" varchar(20) DEFAULT 'form' NOT NULL,
	"proposal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_audit_logs_action_check" CHECK ("admin_audit_logs"."action" in ('product.create', 'product.update', 'product.status_change', 'category.create', 'category.update', 'category.status_change', 'order.status_change', 'order.cancel', 'order.payment_status_change', 'user.role_change', 'user.status_change', 'assistant_proposal.confirm', 'assistant_proposal.cancel')),
	CONSTRAINT "admin_audit_logs_entity_type_check" CHECK ("admin_audit_logs"."entity_type" in ('product', 'category', 'order', 'user', 'assistant_proposal')),
	CONSTRAINT "admin_audit_logs_source_check" CHECK ("admin_audit_logs"."source" in ('form', 'assistant')),
	CONSTRAINT "admin_audit_logs_changes_check" CHECK ("admin_audit_logs"."changes" is null or jsonb_typeof("admin_audit_logs"."changes") = 'object'),
	CONSTRAINT "admin_audit_logs_metadata_check" CHECK ("admin_audit_logs"."metadata" is null or jsonb_typeof("admin_audit_logs"."metadata") = 'object'),
	CONSTRAINT "admin_audit_logs_proposal_check" CHECK (("admin_audit_logs"."source" = 'assistant') = ("admin_audit_logs"."proposal_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_proposal_id_admin_assistant_actions_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."admin_assistant_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_logs_created_idx" ON "admin_audit_logs" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_logs_actor_created_idx" ON "admin_audit_logs" USING btree ("actor_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_logs_entity_created_idx" ON "admin_audit_logs" USING btree ("entity_type","entity_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_logs_action_created_idx" ON "admin_audit_logs" USING btree ("action","created_at" DESC NULLS LAST);