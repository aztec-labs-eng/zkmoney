/**
 * PgAppAttestStore — Postgres-backed storage for Apple App Attest keys.
 *
 * Replaces the JSON-backed AppAttestStore. Links attest keys to users
 * via user_id (not l2Address), making the user store the source of truth.
 */

import type { Pool } from "pg"

export interface AttestRecord {
  publicKey: string
  userId: string
  counter: number
  createdAt: number
}

export class PgAppAttestStore {
  constructor(private readonly pool: Pool) {}

  async register(keyId: string, publicKey: string, userId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_attest_keys (key_id, user_id, public_key)
       VALUES ($1, $2, $3)
       ON CONFLICT (key_id) DO UPDATE SET public_key = $3`,
      [keyId, userId, publicKey],
    )
  }

  async getByKeyId(keyId: string): Promise<AttestRecord | undefined> {
    const result = await this.pool.query(
      `SELECT public_key, user_id, counter, created_at
       FROM app_attest_keys
       WHERE key_id = $1`,
      [keyId],
    )
    if (result.rows.length === 0) return undefined
    const row = result.rows[0]
    return {
      publicKey: row.public_key,
      userId: row.user_id,
      counter: row.counter,
      createdAt: new Date(row.created_at).getTime(),
    }
  }

  async hasKeyId(keyId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM app_attest_keys WHERE key_id = $1 LIMIT 1`,
      [keyId],
    )
    return result.rows.length > 0
  }

  async hasUser(userId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM app_attest_keys WHERE user_id = $1 LIMIT 1`,
      [userId],
    )
    return result.rows.length > 0
  }

  async updateCounter(keyId: string, counter: number): Promise<void> {
    const result = await this.pool.query(
      `UPDATE app_attest_keys SET counter = $2 WHERE key_id = $1`,
      [keyId, counter],
    )
    if (result.rowCount === 0) {
      throw new Error(`No record for keyId ${keyId}`)
    }
  }
}
