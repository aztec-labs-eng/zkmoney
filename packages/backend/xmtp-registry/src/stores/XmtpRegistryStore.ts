/**
 * XmtpRegistryStore — Postgres-backed storage for the
 * `aztecTagHash -> xmtpAddress` registry.
 *
 * Server never sees plaintext tags. Writes are gated by App Attest (at the
 * route layer). All queries are scoped by `network`.
 */

import type { Pool } from "pg"

export interface XmtpIdentifier {
  id: number
  network: string
  tagHash: string
  xmtpAddress: string
  xmtpInboxId: string | null
  appAttestKeyId: string
  createdAt: Date
  updatedAt: Date
}

export interface RegisterArgs {
  tagHash: string
  xmtpAddress: string
  xmtpInboxId?: string
  appAttestKeyId: string
}

/**
 * Outcome of an attempted registration.
 *
 * - `registered` — a fresh row was inserted.
 * - `updated` — an existing row for the same `(network, tag_hash)` was updated
 *   because the same `app_attest_key_id` re-registered (e.g. inbox rotation).
 * - `conflict-tag` — the tag is already registered by a *different* device
 *   (different App Attest key); caller should surface a 409.
 * - `conflict-attest-key` — the attestation key is already bound to a
 *   *different* tag on this network; caller should surface a 409.
 */
export type RegisterResult =
  | { kind: "registered"; record: XmtpIdentifier }
  | { kind: "updated"; record: XmtpIdentifier }
  | { kind: "conflict-tag"; existingAppAttestKeyId: string }
  | { kind: "conflict-attest-key"; existingTagHash: string }

export class XmtpRegistryStore {
  constructor(
    private readonly pool: Pool,
    private readonly network: string,
  ) {}

  /**
   * Register or update the XMTP identifier for a tag.
   *
   * Contract:
   * - Fresh tag + fresh attest key → insert, return `registered`.
   * - Existing tag, same attest key → update xmtp_address / xmtp_inbox_id / updated_at,
   *   return `updated`.
   * - Existing tag, different attest key → return `conflict-tag` (no mutation).
   * - Existing attest key, different tag → return `conflict-attest-key` (no mutation).
   */
  async register(args: RegisterArgs): Promise<RegisterResult> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      // Lock any existing rows that could conflict so two concurrent registrations
      // don't race past the conflict checks.
      const existingByTag = await client.query(
        `SELECT id, network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id, created_at, updated_at
         FROM xmtp_identifiers
         WHERE network = $1 AND tag_hash = $2
         FOR UPDATE`,
        [this.network, args.tagHash],
      )

      const existingByAttest = await client.query(
        `SELECT id, network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id, created_at, updated_at
         FROM xmtp_identifiers
         WHERE network = $1 AND app_attest_key_id = $2
         FOR UPDATE`,
        [this.network, args.appAttestKeyId],
      )

      if (existingByTag.rows.length > 0) {
        const row = existingByTag.rows[0]
        if (row.app_attest_key_id !== args.appAttestKeyId) {
          await client.query("ROLLBACK")
          return {
            kind: "conflict-tag",
            existingAppAttestKeyId: row.app_attest_key_id,
          }
        }
        const updated = await client.query(
          `UPDATE xmtp_identifiers
           SET xmtp_address = $1, xmtp_inbox_id = $2, updated_at = now()
           WHERE id = $3
           RETURNING id, network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id, created_at, updated_at`,
          [args.xmtpAddress, args.xmtpInboxId ?? null, row.id],
        )
        await client.query("COMMIT")
        return { kind: "updated", record: rowToRecord(updated.rows[0]) }
      }

      if (existingByAttest.rows.length > 0) {
        // App Attest key already bound to a *different* tag on this network.
        const row = existingByAttest.rows[0]
        await client.query("ROLLBACK")
        return { kind: "conflict-attest-key", existingTagHash: row.tag_hash }
      }

      const inserted = await client.query(
        `INSERT INTO xmtp_identifiers (network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id, created_at, updated_at`,
        [
          this.network,
          args.tagHash,
          args.xmtpAddress,
          args.xmtpInboxId ?? null,
          args.appAttestKeyId,
        ],
      )
      await client.query("COMMIT")
      return { kind: "registered", record: rowToRecord(inserted.rows[0]) }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }

  /**
   * Resolve a tagHash to an XMTP identifier on this network.
   * Returns null if the tag is not registered.
   */
  async resolveByTagHash(tagHash: string): Promise<XmtpIdentifier | null> {
    const result = await this.pool.query(
      `SELECT id, network, tag_hash, xmtp_address, xmtp_inbox_id, app_attest_key_id, created_at, updated_at
       FROM xmtp_identifiers
       WHERE network = $1 AND tag_hash = $2`,
      [this.network, tagHash],
    )
    if (result.rows.length === 0) return null
    return rowToRecord(result.rows[0])
  }

  /**
   * Check whether an App Attest keyId is already enrolled on this network.
   * Primarily used by the `/register` route to short-circuit with a 409 before
   * running the expensive attestation verification.
   */
  async hasAttestKeyId(keyId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM xmtp_identifiers WHERE app_attest_key_id = $1 AND network = $2 LIMIT 1`,
      [keyId, this.network],
    )
    return result.rows.length > 0
  }
}

function rowToRecord(row: any): XmtpIdentifier {
  return {
    id: row.id,
    network: row.network,
    tagHash: row.tag_hash,
    xmtpAddress: row.xmtp_address,
    xmtpInboxId: row.xmtp_inbox_id,
    appAttestKeyId: row.app_attest_key_id,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  }
}
