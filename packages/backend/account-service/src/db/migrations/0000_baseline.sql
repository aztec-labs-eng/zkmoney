CREATE TABLE "app_attest_keys" (
	"key_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "domain_claims" (
	"key_id" text NOT NULL,
	"name_hash" "bytea" NOT NULL,
	"user_address" "bytea" NOT NULL,
	"nonce" numeric NOT NULL,
	"deadline" bigint NOT NULL,
	"status" text NOT NULL,
	"signature" "bytea",
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_claims_pkey" PRIMARY KEY("key_id","name_hash")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counters" (
	"namespace" text NOT NULL,
	"key_hash" "bytea" NOT NULL,
	"hits" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rate_limit_counters_pkey" PRIMARY KEY("namespace","key_hash")
);
--> statement-breakpoint
CREATE TABLE "sponsorship_quota" (
	"subject" text NOT NULL,
	"account" "bytea" NOT NULL,
	"nonce" numeric NOT NULL,
	"lease_id" uuid NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"sponsored_at" timestamp with time zone,
	CONSTRAINT "sponsorship_quota_pkey" PRIMARY KEY("subject","account","nonce")
);
--> statement-breakpoint
CREATE TABLE "x_oauth_handshakes" (
	"state" text PRIMARY KEY NOT NULL,
	"code_verifier" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "x_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"public_key" jsonb NOT NULL,
	"counter" bigint DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rate_limit_counters_expires_idx" ON "rate_limit_counters" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sponsorship_quota_subject_granted_idx" ON "sponsorship_quota" USING btree ("subject","granted_at");--> statement-breakpoint
CREATE INDEX "sponsorship_quota_unsettled_granted_idx" ON "sponsorship_quota" USING btree ("granted_at") WHERE "sponsorship_quota"."sponsored_at" IS NULL;--> statement-breakpoint
CREATE INDEX "x_oauth_handshakes_expires_at_idx" ON "x_oauth_handshakes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "x_sessions_expires_at_idx" ON "x_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "x_sessions_subject_idx" ON "x_sessions" USING btree ("subject");