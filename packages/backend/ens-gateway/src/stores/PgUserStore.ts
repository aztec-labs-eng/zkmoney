/**
 * PgUserStore — Postgres-backed storage for user registrations.
 *
 * Three-table schema:
 *   users         — immutable identity anchored on tagging public key (tpk_m).
 *                   Also owns the XMTP binding (xmtp_address, xmtp_inbox_id).
 *   l2_bindings   — per-rollup L2 address bindings
 *   name_bindings — mutable tag-to-user mapping (append-only history)
 *
 * All reads are async. Mutations use Postgres transactions for atomicity.
 */

import type { Pool } from "pg"
import {
  XmtpAddressConflictError,
  type IUserStore,
  type TagRecord,
  type TagResolution,
  type OwnerRecord,
  type XmtpResolution,
} from "./IUserStore.js"

// ── Store ───────────────────────────────────────────────────────────────────

export class PgUserStore implements IUserStore {
  constructor(private readonly pool: Pool) {}

  // ── Tag queries ─────────────────────────────────────────────────────────

  async getTagStatus(tag: string): Promise<TagRecord | undefined> {
    const result = await this.pool.query(
      `SELECT
         u.tagging_public_key,
         nb.is_active,
         (
           SELECT nb2.name
           FROM name_bindings nb2
           WHERE nb2.user_id = u.id AND nb2.is_active = true
           LIMIT 1
         ) AS successor
       FROM name_bindings nb
       JOIN users u ON u.id = nb.user_id
       WHERE nb.name = $1
       ORDER BY nb.created_at DESC
       LIMIT 1`,
      [tag],
    )

    if (result.rows.length === 0) return undefined

    const row = result.rows[0]
    return {
      taggingPublicKey: row.tagging_public_key,
      status: row.is_active ? "active" : "retired",
      successor: !row.is_active && row.successor !== tag ? row.successor : undefined,
    }
  }

  async resolveTag(tag: string, rollupId: string): Promise<TagResolution | undefined> {
    const result = await this.pool.query(
      `SELECT
         lb.l2_address,
         lb.rollup_id,
         u.tagging_public_key,
         u.spending_public_key,
         u.viewing_key_node_xpriv,
         u.refund_base_public_key,
         u.xmtp_address,
         u.xmtp_inbox_id
       FROM name_bindings nb
       JOIN users u ON u.id = nb.user_id
       JOIN l2_bindings lb ON lb.user_id = u.id AND lb.rollup_id = $2 AND lb.is_active = true
       WHERE nb.name = $1 AND nb.is_active = true`,
      [tag, rollupId],
    )

    if (result.rows.length === 0) return undefined

    const row = result.rows[0]
    return {
      l2Address: row.l2_address,
      rollupId: row.rollup_id,
      taggingPublicKey: row.tagging_public_key,
      spendingPublicKey: row.spending_public_key ?? undefined,
      viewingKeyNodeXpriv: row.viewing_key_node_xpriv ?? undefined,
      refundBasePublicKey: row.refund_base_public_key ?? undefined,
      xmtpAddress: row.xmtp_address ?? undefined,
      xmtpInboxId: row.xmtp_inbox_id ?? undefined,
    }
  }

  async hasTag(tag: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM name_bindings WHERE name = $1 LIMIT 1`,
      [tag],
    )
    return result.rows.length > 0
  }

  // ── Owner queries ───────────────────────────────────────────────────────

  async getByOwner(l2Address: string): Promise<OwnerRecord | undefined> {
    const result = await this.pool.query(
      `SELECT
         u.id AS user_id,
         u.tagging_public_key,
         u.xmtp_address,
         u.xmtp_inbox_id,
         u.created_at AS user_created_at,
         lb.rollup_id
       FROM l2_bindings lb
       JOIN users u ON u.id = lb.user_id
       WHERE lb.l2_address = $1 AND lb.is_active = true
       LIMIT 1`,
      [l2Address],
    )

    if (result.rows.length === 0) return undefined

    const {
      user_id: userId,
      tagging_public_key,
      xmtp_address,
      xmtp_inbox_id,
      user_created_at,
      rollup_id,
    } = result.rows[0]

    const activeResult = await this.pool.query(
      `SELECT name FROM name_bindings WHERE user_id = $1 AND is_active = true LIMIT 1`,
      [userId],
    )

    if (activeResult.rows.length === 0) return undefined

    const bindingsResult = await this.pool.query(
      `SELECT name, is_active
       FROM name_bindings
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId],
    )

    const bindings = bindingsResult.rows
    const editCount = Math.max(0, bindings.length - 1)
    const activeTag = activeResult.rows[0].name
    const previousTag = bindings.length > 1 ? bindings[bindings.length - 2]?.name : undefined

    return {
      userId,
      tag: activeTag,
      previousTag: previousTag !== activeTag ? previousTag : undefined,
      taggingPublicKey: tagging_public_key,
      rollupId: rollup_id,
      editCount,
      registeredAt: new Date(user_created_at).getTime(),
      xmtpAddress: xmtp_address ?? undefined,
      xmtpInboxId: xmtp_inbox_id ?? undefined,
    }
  }

  async hasOwner(l2Address: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM l2_bindings WHERE l2_address = $1 AND is_active = true LIMIT 1`,
      [l2Address],
    )
    return result.rows.length > 0
  }

  // ── XMTP queries ────────────────────────────────────────────────────────

  async resolveByXmtpAddress(xmtpAddress: string): Promise<XmtpResolution | undefined> {
    // Case-insensitive lookup; response carries the stored casing.
    const result = await this.pool.query(
      `SELECT
         u.tagging_public_key,
         u.xmtp_address,
         u.xmtp_inbox_id,
         nb.name AS tag,
         lb.l2_address,
         lb.rollup_id
       FROM users u
       JOIN name_bindings nb ON nb.user_id = u.id AND nb.is_active = true
       JOIN l2_bindings lb ON lb.user_id = u.id AND lb.is_active = true
       WHERE lower(u.xmtp_address) = lower($1)
       ORDER BY lb.created_at DESC
       LIMIT 1`,
      [xmtpAddress],
    )

    if (result.rows.length === 0) return undefined

    const row = result.rows[0]
    return {
      tag: row.tag,
      l2Address: row.l2_address,
      rollupId: row.rollup_id,
      taggingPublicKey: row.tagging_public_key,
      xmtpAddress: row.xmtp_address,
      xmtpInboxId: row.xmtp_inbox_id ?? undefined,
    }
  }

  // ── Mutations ─────────────────────────────────────────────────────────

  async register(
    tag: string,
    taggingPublicKey: string,
    l2Address: string,
    rollupId: string,
    opts: {
      xmtpAddress: string
      xmtpInboxId?: string
      spendingPublicKey?: string
      viewingKeyNodeXpriv?: string
      refundBasePublicKey?: string
    },
  ): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      // Look up existing user by tagging key (lock for upsert semantics).
      const existingUser = await client.query(
        `SELECT id, xmtp_address FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )

      if (existingUser.rows.length > 0) {
        const existingXmtp = existingUser.rows[0].xmtp_address as string | null
        // Idempotent: same tagging key + same xmtp address → no-op.
        if (
          existingXmtp !== null &&
          existingXmtp.toLowerCase() === opts.xmtpAddress.toLowerCase()
        ) {
          await client.query("COMMIT")
          return
        }
        // Same tagging key but no xmtp binding yet (pre-consolidation row) →
        // allow patching in the xmtp binding atomically. This supports the R16
        // migration path where existing users re-register on launch.
        if (existingXmtp === null) {
          // Verify xmtp_address isn't already owned by a *different* account.
          const xmtpConflict = await client.query(
            `SELECT 1 FROM users
             WHERE lower(xmtp_address) = lower($1) AND tagging_public_key <> $2
             LIMIT 1`,
            [opts.xmtpAddress, taggingPublicKey],
          )
          if (xmtpConflict.rows.length > 0) {
            throw new XmtpAddressConflictError()
          }
          await client.query(
            `UPDATE users
             SET xmtp_address = $1,
                 xmtp_inbox_id = COALESCE($2, xmtp_inbox_id)
             WHERE id = $3`,
            [opts.xmtpAddress, opts.xmtpInboxId ?? null, existingUser.rows[0].id],
          )
          await client.query("COMMIT")
          return
        }
        // Same tagging key but a different xmtp address — not idempotent.
        // The derivation is deterministic, so this shouldn't happen in
        // practice. Treat as a conflict for safety.
        throw new XmtpAddressConflictError(
          "tagging key already bound to a different xmtp address",
        )
      }

      // No existing user for this tagging key. Check that the candidate
      // xmtp_address isn't already owned by someone else.
      const xmtpConflict = await client.query(
        `SELECT 1 FROM users WHERE lower(xmtp_address) = lower($1) LIMIT 1`,
        [opts.xmtpAddress],
      )
      if (xmtpConflict.rows.length > 0) {
        throw new XmtpAddressConflictError()
      }

      // Check tag not already taken
      const existingTag = await client.query(
        `SELECT 1 FROM name_bindings WHERE name = $1 LIMIT 1`,
        [tag],
      )
      if (existingTag.rows.length > 0) {
        throw new Error("tag already taken")
      }

      // Insert user with full identity bundle
      const insertUser = await client.query(
        `INSERT INTO users (
           tagging_public_key,
           spending_public_key,
           viewing_key_node_xpriv,
           refund_base_public_key,
           xmtp_address,
           xmtp_inbox_id
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          taggingPublicKey,
          opts.spendingPublicKey ?? null,
          opts.viewingKeyNodeXpriv ?? null,
          opts.refundBasePublicKey ?? null,
          opts.xmtpAddress,
          opts.xmtpInboxId ?? null,
        ],
      )
      const userId = insertUser.rows[0].id

      // Create active name binding
      await client.query(
        `INSERT INTO name_bindings (name, user_id, is_active)
         VALUES ($1, $2, true)`,
        [tag, userId],
      )

      // Create L2 binding
      await client.query(
        `INSERT INTO l2_bindings (user_id, l2_address, rollup_id, is_active)
         VALUES ($1, $2, $3, true)`,
        [userId, l2Address, rollupId],
      )

      await client.query("COMMIT")
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  async updateTag(oldTag: string, newTag: string, taggingPublicKey: string): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      const userResult = await client.query(
        `SELECT id FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )
      if (userResult.rows.length === 0) {
        throw new Error("tag does not belong to this account")
      }
      const userId = userResult.rows[0].id

      const activeBinding = await client.query(
        `SELECT name FROM name_bindings WHERE user_id = $1 AND is_active = true FOR UPDATE`,
        [userId],
      )
      if (activeBinding.rows.length === 0 || activeBinding.rows[0].name !== oldTag) {
        throw new Error("tag does not belong to this account")
      }

      const bindingCount = await client.query(
        `SELECT COUNT(*) AS count FROM name_bindings WHERE user_id = $1`,
        [userId],
      )
      if (parseInt(bindingCount.rows[0].count, 10) > 1) {
        throw new Error("edit limit reached")
      }

      const existingTag = await client.query(
        `SELECT 1 FROM name_bindings WHERE name = $1 LIMIT 1`,
        [newTag],
      )
      if (existingTag.rows.length > 0) {
        throw new Error("tag already taken")
      }

      await client.query(
        `UPDATE name_bindings SET is_active = false, expires_at = now()
         WHERE name = $1 AND user_id = $2 AND is_active = true`,
        [oldTag, userId],
      )

      await client.query(
        `INSERT INTO name_bindings (name, user_id, is_active)
         VALUES ($1, $2, true)`,
        [newTag, userId],
      )

      await client.query("COMMIT")
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  async registerL2Address(
    taggingPublicKey: string,
    l2Address: string,
    rollupId: string,
  ): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      const userResult = await client.query(
        `SELECT id FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )
      if (userResult.rows.length === 0) {
        throw new Error("user not found")
      }
      const userId = userResult.rows[0].id

      await client.query(
        `UPDATE l2_bindings SET is_active = false
         WHERE user_id = $1 AND rollup_id = $2 AND is_active = true`,
        [userId, rollupId],
      )

      await client.query(
        `INSERT INTO l2_bindings (user_id, l2_address, rollup_id, is_active)
         VALUES ($1, $2, $3, true)`,
        [userId, l2Address, rollupId],
      )

      await client.query("COMMIT")
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  // ── Stats ─────────────────────────────────────────────────────────────

  async getCount(): Promise<number> {
    const result = await this.pool.query(
      `SELECT COUNT(*) AS count FROM name_bindings WHERE is_active = true`,
    )
    return parseInt(result.rows[0].count, 10)
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────

  async close(): Promise<void> {
    await this.pool.end()
  }
}

export default PgUserStore
