CREATE TABLE "jwk_ids" (
	"id" serial PRIMARY KEY NOT NULL,
	"network_id" varchar(255) NOT NULL,
	"jwk_id" varchar(66) NOT NULL,
	"last_updated" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "jwk_network_id_idx" ON "jwk_ids" USING btree ("network_id","jwk_id");