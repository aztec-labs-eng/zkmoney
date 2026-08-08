/**
 * Drizzle schema for the account-service store. `drizzle-kit generate` diffs this to produce the
 * migrations in ./migrations, so a schema change with no migration file fails CI.
 */
import { sql } from "drizzle-orm"
import {
  bigint,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"

/** drizzle-orm 0.38 has no built-in bytea. */
const bytea = customType<{ data: Buffer }>({
  dataType: () => "bytea",
})

/** App Attest key registry: one row per attested key, `counter` is the replay guard. */
export const appAttestKeys = pgTable("app_attest_keys", {
  keyId: text("key_id").primaryKey(),
  publicKey: text("public_key").notNull(),
  counter: bigint("counter", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Tag-claim ledger. user_address holds an HMAC-SHA256 digest, never a raw address — the
 * plaintext-era rows were purged and the column is peppered at write time.
 */
export const domainClaims = pgTable(
  "domain_claims",
  {
    keyId: text("key_id").notNull(),
    nameHash: bytea("name_hash").notNull(),
    userAddress: bytea("user_address").notNull(),
    nonce: numeric("nonce").notNull(),
    deadline: bigint("deadline", { mode: "bigint" }).notNull(),
    status: text("status").notNull(),
    signature: bytea("signature"),
    attempts: integer("attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "domain_claims_pkey", columns: [t.keyId, t.nameHash] })],
)

/** Limiter counters. Written on nearly every request, so they sit on their own pool. */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    namespace: text("namespace").notNull(),
    keyHash: bytea("key_hash").notNull(),
    hits: integer("hits").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: "rate_limit_counters_pkey", columns: [t.namespace, t.keyHash] }),
    index("rate_limit_counters_expires_idx").on(t.expiresAt),
  ],
)

/** Sponsorship quota ledger. `sponsored_at IS NULL` is the unsettled lease, hence the partial index. */
export const sponsorshipQuota = pgTable(
  "sponsorship_quota",
  {
    subject: text("subject").notNull(),
    account: bytea("account").notNull(),
    nonce: numeric("nonce").notNull(),
    leaseId: uuid("lease_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
    sponsoredAt: timestamp("sponsored_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "sponsorship_quota_pkey", columns: [t.subject, t.account, t.nonce] }),
    index("sponsorship_quota_subject_granted_idx").on(t.subject, t.grantedAt),
    index("sponsorship_quota_unsettled_granted_idx")
      .on(t.grantedAt)
      .where(sql`${t.sponsoredAt} IS NULL`),
  ],
)

/** Short-lived PKCE handshakes, swept by expires_at. */
export const xOauthHandshakes = pgTable(
  "x_oauth_handshakes",
  {
    state: text("state").primaryKey(),
    codeVerifier: text("code_verifier").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("x_oauth_handshakes_expires_at_idx").on(t.expiresAt)],
)

export const xSessions = pgTable(
  "x_sessions",
  {
    sessionId: text("session_id").primaryKey(),
    subject: text("subject").notNull(),
    publicKey: jsonb("public_key").notNull(),
    counter: bigint("counter", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("x_sessions_expires_at_idx").on(t.expiresAt),
    index("x_sessions_subject_idx").on(t.subject),
  ],
)
