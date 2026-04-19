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

// Postgres BYTEA columns. Drizzle has no first-class bytea primitive; use
// customType to emit BYTEA and round-trip Buffer values.
const bytea = customType<{ data: Buffer; notNull: true }>({
  dataType() {
    return "bytea"
  },
})

export const deviceKeys = pgTable(
  "device_keys",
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
    uniqueIndex("device_keys_network_app_attest_key_id_key").on(
      table.network,
      table.appAttestKeyId,
    ),
  ],
)

export const transferEvents = pgTable(
  "transfer_events",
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
    uniqueIndex("transfer_events_network_key_counter_key").on(
      table.network,
      table.appAttestKeyId,
      table.counter,
    ),
    index("idx_transfer_events_recipient").on(
      table.network,
      table.recipientHash,
      table.id,
    ),
    index("idx_transfer_events_ratelimit").on(
      table.network,
      table.appAttestKeyId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.network, table.appAttestKeyId],
      foreignColumns: [deviceKeys.network, deviceKeys.appAttestKeyId],
      name: "transfer_events_device_keys_fk",
    }),
  ],
)

export type DeviceKey = typeof deviceKeys.$inferSelect
export type NewDeviceKey = typeof deviceKeys.$inferInsert
export type TransferEvent = typeof transferEvents.$inferSelect
export type NewTransferEvent = typeof transferEvents.$inferInsert
