/**
 * PgUserStore — Postgres-backed storage for user registrations.
 *
 * Three-table schema:
 *   users         — immutable identity anchored on tagging public key (tpk_m)
 *   l2_bindings   — per-rollup L2 address bindings
 *   name_bindings — mutable tag-to-user mapping (append-only history)
 *
 * All reads are async. Mutations use Postgres transactions for atomicity.
 */

import type { Pool } from "pg"
import type {
  IUserStore,
  TagRecord,
  TagResolution,
  OwnerRecord,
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
    console.log(`[PgUserStore.resolveTag] tag="${tag}" rollupId="${rollupId}"`)

    // Debug: check if the tag exists at all (ignoring rollupId)
    const debugName = await this.pool.query(
      `SELECT nb.name, nb.user_id, nb.is_active FROM name_bindings nb WHERE nb.name = $1`,
      [tag],
    )
    console.log(`[PgUserStore.resolveTag] name_bindings for "${tag}":`, debugName.rows)

    if (debugName.rows.length > 0) {
      const userId = debugName.rows[0].user_id
      const debugL2 = await this.pool.query(
        `SELECT lb.l2_address, lb.rollup_id, lb.is_active FROM l2_bindings lb WHERE lb.user_id = $1`,
        [userId],
      )
      console.log(`[PgUserStore.resolveTag] l2_bindings for user ${userId}:`, debugL2.rows)

      const debugUser = await this.pool.query(
        `SELECT u.id, u.tagging_public_key IS NOT NULL as has_tagging, u.spending_public_key IS NOT NULL as has_spending, u.viewing_key_node_xpriv IS NOT NULL as has_viewing, u.refund_base_public_key IS NOT NULL as has_refund FROM users u WHERE u.id = $1`,
        [userId],
      )
      console.log(`[PgUserStore.resolveTag] user keys:`, debugUser.rows)
    }

    const result = await this.pool.query(
      `SELECT
         lb.l2_address,
         lb.rollup_id,
         u.tagging_public_key,
         u.spending_public_key,
         u.viewing_key_node_xpriv,
         u.refund_base_public_key
       FROM name_bindings nb
       JOIN users u ON u.id = nb.user_id
       JOIN l2_bindings lb ON lb.user_id = u.id AND lb.rollup_id = $2 AND lb.is_active = true
       WHERE nb.name = $1 AND nb.is_active = true`,
      [tag, rollupId],
    )

    console.log(`[PgUserStore.resolveTag] final query returned ${result.rows.length} rows`)
    if (result.rows.length === 0) return undefined

    const row = result.rows[0]
    return {
      l2Address: row.l2_address,
      rollupId: row.rollup_id,
      taggingPublicKey: row.tagging_public_key,
      spendingPublicKey: row.spending_public_key ?? undefined,
      viewingKeyNodeXpriv: row.viewing_key_node_xpriv ?? undefined,
      refundBasePublicKey: row.refund_base_public_key ?? undefined,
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
         u.created_at AS user_created_at,
         lb.rollup_id
       FROM l2_bindings lb
       JOIN users u ON u.id = lb.user_id
       WHERE lb.l2_address = $1 AND lb.is_active = true
       LIMIT 1`,
      [l2Address],
    )

    if (result.rows.length === 0) return undefined

    const { user_id: userId, tagging_public_key, user_created_at, rollup_id } = result.rows[0]

    // Get current active tag
    const activeResult = await this.pool.query(
      `SELECT name FROM name_bindings WHERE user_id = $1 AND is_active = true LIMIT 1`,
      [userId],
    )

    if (activeResult.rows.length === 0) return undefined

    // Get all bindings to compute edit count and previous tag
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
    }
  }

  async hasOwner(l2Address: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM l2_bindings WHERE l2_address = $1 AND is_active = true LIMIT 1`,
      [l2Address],
    )
    return result.rows.length > 0
  }

  // ── Mutations ─────────────────────────────────────────────────────────

  async register(
    tag: string,
    taggingPublicKey: string,
    l2Address: string,
    rollupId: string,
    opts?: {
      spendingPublicKey?: string
      viewingKeyNodeXpriv?: string
      refundBasePublicKey?: string
    },
  ): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      // Check tagging key not already registered
      const existingUser = await client.query(
        `SELECT id FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )
      if (existingUser.rows.length > 0) {
        throw new Error("account already has a tag")
      }

      // Check tag not already taken
      const existingTag = await client.query(
        `SELECT 1 FROM name_bindings WHERE name = $1 LIMIT 1`,
        [tag],
      )
      if (existingTag.rows.length > 0) {
        throw new Error("tag already taken")
      }

      // Insert user
      const insertUser = await client.query(
        `INSERT INTO users (tagging_public_key, spending_public_key, viewing_key_node_xpriv, refund_base_public_key)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          taggingPublicKey,
          opts?.spendingPublicKey ?? null,
          opts?.viewingKeyNodeXpriv ?? null,
          opts?.refundBasePublicKey ?? null,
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

      // Get user by tagging public key and lock
      const userResult = await client.query(
        `SELECT id FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )
      if (userResult.rows.length === 0) {
        throw new Error("tag does not belong to this account")
      }
      const userId = userResult.rows[0].id

      // Verify current active tag matches oldTag
      const activeBinding = await client.query(
        `SELECT name FROM name_bindings WHERE user_id = $1 AND is_active = true FOR UPDATE`,
        [userId],
      )
      if (activeBinding.rows.length === 0 || activeBinding.rows[0].name !== oldTag) {
        throw new Error("tag does not belong to this account")
      }

      // Check edit limit
      const bindingCount = await client.query(
        `SELECT COUNT(*) AS count FROM name_bindings WHERE user_id = $1`,
        [userId],
      )
      if (parseInt(bindingCount.rows[0].count, 10) > 1) {
        throw new Error("edit limit reached")
      }

      // Check new tag is not taken
      const existingTag = await client.query(
        `SELECT 1 FROM name_bindings WHERE name = $1 LIMIT 1`,
        [newTag],
      )
      if (existingTag.rows.length > 0) {
        throw new Error("tag already taken")
      }

      // Deactivate old binding
      await client.query(
        `UPDATE name_bindings SET is_active = false, expires_at = now()
         WHERE name = $1 AND user_id = $2 AND is_active = true`,
        [oldTag, userId],
      )

      // Create new active binding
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

      // Get user by tagging public key
      const userResult = await client.query(
        `SELECT id FROM users WHERE tagging_public_key = $1 FOR UPDATE`,
        [taggingPublicKey],
      )
      if (userResult.rows.length === 0) {
        throw new Error("user not found")
      }
      const userId = userResult.rows[0].id

      // Deactivate any existing binding for this rollup
      await client.query(
        `UPDATE l2_bindings SET is_active = false
         WHERE user_id = $1 AND rollup_id = $2 AND is_active = true`,
        [userId, rollupId],
      )

      // Create new active binding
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
