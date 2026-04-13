/**
 * DeviceKeyStore — Postgres-backed storage for enrolled Ed25519 device keys.
 *
 * Each device registers via App Attest and enrolls an Ed25519 public key
 * bound to a sender L2 address. Follows the PgAppAttestStore pattern from ens-gateway.
 */

import type { Pool } from "pg"

export interface DeviceKey {
  id: number
  senderAddress: string
  appAttestKeyId: string
  devicePublicKey: string
  createdAt: Date
  revokedAt: Date | null
}

export class DeviceKeyStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Enroll a new device key for a sender address.
   * Returns the deviceKeyId (row id) for future reference.
   */
  async register(
    senderAddress: string,
    appAttestKeyId: string,
    devicePublicKey: string,
  ): Promise<number> {
    const result = await this.pool.query(
      `INSERT INTO device_keys (sender_address, app_attest_key_id, device_public_key)
       VALUES ($1, $2, $3)
       ON CONFLICT (sender_address, device_public_key)
       DO UPDATE SET app_attest_key_id = $2, created_at = now(), revoked_at = NULL
       RETURNING id`,
      [senderAddress, appAttestKeyId, devicePublicKey],
    )
    return result.rows[0].id
  }

  /**
   * Look up a device key by its id (deviceKeyId).
   * Returns null if not found.
   */
  async getById(deviceKeyId: number): Promise<DeviceKey | null> {
    const result = await this.pool.query(
      `SELECT id, sender_address, app_attest_key_id, device_public_key, created_at, revoked_at
       FROM device_keys
       WHERE id = $1`,
      [deviceKeyId],
    )
    if (result.rows.length === 0) return null
    const row = result.rows[0]
    return {
      id: row.id,
      senderAddress: row.sender_address,
      appAttestKeyId: row.app_attest_key_id,
      devicePublicKey: row.device_public_key,
      createdAt: new Date(row.created_at),
      revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    }
  }

  /**
   * Check if a sender has any enrolled (non-revoked) device key.
   */
  async hasActiveSender(senderAddress: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM device_keys
       WHERE sender_address = $1 AND revoked_at IS NULL
       LIMIT 1`,
      [senderAddress],
    )
    return result.rows.length > 0
  }

  /**
   * Check if an App Attest keyId is already enrolled.
   */
  async hasAttestKeyId(keyId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM device_keys WHERE app_attest_key_id = $1 LIMIT 1`,
      [keyId],
    )
    return result.rows.length > 0
  }

  /**
   * Revoke a device key by id.
   */
  async revoke(deviceKeyId: number): Promise<void> {
    await this.pool.query(
      `UPDATE device_keys SET revoked_at = now() WHERE id = $1`,
      [deviceKeyId],
    )
  }
}
