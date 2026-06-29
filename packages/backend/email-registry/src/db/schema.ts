import { pgTable, serial, varchar, timestamp, uniqueIndex } from "drizzle-orm/pg-core"

// JWK IDs table
export const jwkIds = pgTable(
  "jwk_ids",
  {
    id: serial("id").primaryKey(),
    networkId: varchar("network_id", { length: 255 }).notNull(),
    jwkId: varchar("jwk_id", { length: 66 }).notNull(),
    lastUpdated: timestamp("last_updated").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("jwk_network_id_idx").on(table.networkId, table.jwkId)],
)

// SubHash Mappings table
export const subHashMappings = pgTable(
  "sub_hash_mappings",
  {
    id: serial("id").primaryKey(),
    networkId: varchar("network_id", { length: 255 }).notNull(),
    emailHash: varchar("email_hash", { length: 66 }).notNull(),
    subHash: varchar("sub_hash", { length: 66 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("subhash_network_email_idx").on(table.networkId, table.emailHash)],
)

// Types inferred from schema
export type JwkId = typeof jwkIds.$inferSelect
export type NewJwkId = typeof jwkIds.$inferInsert

export type SubHashMapping = typeof subHashMappings.$inferSelect
export type NewSubHashMapping = typeof subHashMappings.$inferInsert
