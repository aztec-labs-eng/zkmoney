import {
  pgTable,
  serial,
  varchar,
  text,
  timestamp,
  index,
  uniqueIndex,
  bigint,
  customType,
  foreignKey,
} from "drizzle-orm/pg-core"

// ── v1 (kept live during rollout per PRIVACY_REFACTOR_PLAN_V2.md §10) ───────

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

// ── v2 (PRIVACY_REFACTOR_PLAN_V2.md §5) ─────────────────────────────────────

// Postgres BYTEA columns. Drizzle has no first-class bytea primitive; use
// customType to emit BYTEA and round-trip Buffer values.
const bytea = customType<{ data: Buffer; notNull: true }>({
  dataType() {
    return "bytea"
  },
})

export const deviceKeysV2 = pgTable(
  "device_keys_v2",
  {
    id: serial("id").primaryKey(),
    network: varchar("network", { length: 10 }).notNull(),
    appAttestKeyId: text("app_attest_key_id").notNull(),
    attestedPublicKey: bytea("attested_public_key").notNull(),
    attestationObject: bytea("attestation_object").notNull(),
    environment: varchar("environment", { length: 16 }).notNull(),
    counterFloor: bigint("counter_floor", { mode: "number" }).notNull().default(0),
    attestedAt: timestamp("attested_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("device_keys_v2_network_app_attest_key_id_key").on(
      table.network,
      table.appAttestKeyId,
    ),
  ],
)

export const transferEventsV2 = pgTable(
  "transfer_events_v2",
  {
    id: serial("id").primaryKey(),
    network: varchar("network", { length: 10 }).notNull(),
    appAttestKeyId: text("app_attest_key_id").notNull(),
    recipientHash: varchar("recipient_hash", { length: 64 }).notNull(),
    encryptedSender: text("encrypted_sender").notNull(),
    assertion: text("assertion").notNull(),
    counter: bigint("counter", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("transfer_events_v2_network_key_counter_key").on(
      table.network,
      table.appAttestKeyId,
      table.counter,
    ),
    index("idx_transfer_events_v2_recipient").on(
      table.network,
      table.recipientHash,
      table.id,
    ),
    index("idx_transfer_events_v2_ratelimit").on(
      table.network,
      table.appAttestKeyId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.network, table.appAttestKeyId],
      foreignColumns: [deviceKeysV2.network, deviceKeysV2.appAttestKeyId],
      name: "transfer_events_v2_device_keys_v2_fk",
    }),
  ],
)

export type DeviceKeyV2 = typeof deviceKeysV2.$inferSelect
export type NewDeviceKeyV2 = typeof deviceKeysV2.$inferInsert
export type TransferEventV2 = typeof transferEventsV2.$inferSelect
export type NewTransferEventV2 = typeof transferEventsV2.$inferInsert
