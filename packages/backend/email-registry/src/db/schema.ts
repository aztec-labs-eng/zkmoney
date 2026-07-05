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

// Types inferred from schema
export type JwkId = typeof jwkIds.$inferSelect
export type NewJwkId = typeof jwkIds.$inferInsert
