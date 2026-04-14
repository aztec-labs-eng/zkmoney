import { pgTable, serial, varchar, text, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"

export const transferEvents = pgTable(
  "transfer_events",
  {
    id: serial("id").primaryKey(),
    network: varchar("network", { length: 10 }).notNull(),
    senderHash: varchar("sender_hash", { length: 64 }).notNull(),
    recipientHash: varchar("recipient_hash", { length: 64 }).notNull(),
    encryptedSender: text("encrypted_sender").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_transfer_events_recipient_id").on(table.network, table.recipientHash, table.id),
    uniqueIndex("idx_transfer_events_sender_recipient").on(table.network, table.senderHash, table.recipientHash),
  ],
)

export type TransferEvent = typeof transferEvents.$inferSelect
export type NewTransferEvent = typeof transferEvents.$inferInsert
