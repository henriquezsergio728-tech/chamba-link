CREATE TYPE "mfa_status" AS ENUM('pending', 'active');--> statement-breakpoint
CREATE TABLE "account_mfa" (
	"account_id" uuid PRIMARY KEY,
	"secret" text NOT NULL,
	"status" "mfa_status" DEFAULT 'pending'::"mfa_status" NOT NULL,
	"last_used_step" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	CONSTRAINT "account_mfa_active_activated_at" CHECK ("status" <> 'active' OR "activated_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "account_recovery_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"account_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_recovery_codes_account_id_code_hash_key" UNIQUE("account_id","code_hash")
);
--> statement-breakpoint
CREATE TABLE "mfa_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"token_hash" text NOT NULL UNIQUE,
	"account_id" uuid NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mfa_challenges_account_id_idx" ON "mfa_challenges" ("account_id");--> statement-breakpoint
ALTER TABLE "account_mfa" ADD CONSTRAINT "account_mfa_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "account_recovery_codes" ADD CONSTRAINT "account_recovery_codes_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mfa_challenges" ADD CONSTRAINT "mfa_challenges_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- Exactly what api/src runs on these tables (ADR 0013, ADR 0019). UPDATE ... WHERE ... RETURNING and DELETE ... WHERE
-- also need SELECT. Enrollment replaces a pending factor with DELETE and INSERT, so secret is never updated in place.
GRANT SELECT, INSERT, DELETE ON "account_mfa" TO "chambalink_app";
--> statement-breakpoint
GRANT UPDATE ("status", "activated_at", "last_used_step") ON "account_mfa" TO "chambalink_app";
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "account_recovery_codes" TO "chambalink_app";
--> statement-breakpoint
GRANT UPDATE ("used_at") ON "account_recovery_codes" TO "chambalink_app";
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "mfa_challenges" TO "chambalink_app";
--> statement-breakpoint
GRANT UPDATE ("attempts") ON "mfa_challenges" TO "chambalink_app";
