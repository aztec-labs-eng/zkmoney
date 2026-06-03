/**
 * PgEventCursorStore — Postgres-backed forward-only block cursor.
 *
 * Schema: `event_cursor` (chain_id PK, last_seen_block BIGINT, updated_at).
 * See `src/db/migrations/006_create_event_cursor.sql`.
 */

import type { Pool } from "pg"

import type { IEventCursorStore } from "./IEventCursorStore.js"

export class PgEventCursorStore implements IEventCursorStore {
  constructor(private readonly pool: Pool) {}

  async get(chainId: string): Promise<bigint | null> {
    const result = await this.pool.query(
      `SELECT last_seen_block FROM event_cursor WHERE chain_id = $1`,
      [chainId],
    )
    if (result.rows.length === 0) return null
    return BigInt(result.rows[0].last_seen_block)
  }

  async initialize(chainId: string, block: bigint): Promise<void> {
    // ON CONFLICT DO NOTHING — racing initialisers leave the first writer's
    // value in place. The caller's expectation is "set a starting line if
    // none exists", not "force-overwrite".
    await this.pool.query(
      `INSERT INTO event_cursor (chain_id, last_seen_block, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (chain_id) DO NOTHING`,
      [chainId, block.toString()],
    )
  }

  async advance(chainId: string, block: bigint): Promise<bigint> {
    const result = await this.pool.query(
      `UPDATE event_cursor
       SET last_seen_block = $2,
           updated_at = now()
       WHERE chain_id = $1 AND last_seen_block < $2
       RETURNING last_seen_block`,
      [chainId, block.toString()],
    )
    if (result.rows.length > 0) return BigInt(result.rows[0].last_seen_block)

    // No-op update: another writer was already at-or-ahead. Re-read so the
    // caller sees the current value.
    const current = await this.get(chainId)
    if (current === null) {
      throw new Error(`event_cursor row for ${chainId} missing — call initialize() first`)
    }
    return current
  }
}

export default PgEventCursorStore
