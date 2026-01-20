CREATE TABLE "escrow_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"network_id" varchar(255) NOT NULL,
	"contract_address" varchar(66) NOT NULL,
	"tx_hash" varchar(66) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jwk_ids" (
	"id" serial PRIMARY KEY NOT NULL,
	"network_id" varchar(255) NOT NULL,
	"jwk_id" varchar(66) NOT NULL,
	"last_updated" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sub_hash_mappings" (
	"id" serial PRIMARY KEY NOT NULL,
	"network_id" varchar(255) NOT NULL,
	"email_hash" varchar(66) NOT NULL,
	"sub_hash" varchar(66) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "escrow_network_contract_idx" ON "escrow_records" USING btree ("network_id","contract_address");--> statement-breakpoint
CREATE UNIQUE INDEX "jwk_network_id_idx" ON "jwk_ids" USING btree ("network_id","jwk_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subhash_network_email_idx" ON "sub_hash_mappings" USING btree ("network_id","email_hash");