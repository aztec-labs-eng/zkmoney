import { pgTable, serial, varchar, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"

/**
 * Mapping of an Aztec-tag hash to the user's XMTP identity.
 * See migrations/001_create.sql for the authoritative schema and rationale.
 */
export const xmtpIdentifiers = pgTable(
  "xmtp_identifiers",
  {
    id: serial("id").primaryKey(),
    network: varchar("network", { length: 20 }).notNull(),
    tagHash: varchar("tag_hash", { length: 64 }).notNull(),
    xmtpAddress: varchar("xmtp_address", { length: 42 }).notNull(),
    xmtpInboxId: varchar("xmtp_inbox_id", { length: 128 }),
    appAttestKeyId: varchar("app_attest_key_id", { length: 128 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("idx_xmtp_identifiers_tag").on(table.network, table.tagHash),
    uniqueIndex("idx_xmtp_identifiers_attest_key").on(table.network, table.appAttestKeyId),
    index("idx_xmtp_identifiers_address").on(table.network, table.xmtpAddress),
  ],
)

export type XmtpIdentifier = typeof xmtpIdentifiers.$inferSelect
export type NewXmtpIdentifier = typeof xmtpIdentifiers.$inferInsert
