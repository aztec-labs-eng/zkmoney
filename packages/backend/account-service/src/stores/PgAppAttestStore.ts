/**
 * PgAppAttestStore — App-Attest device keys + monotonic assertion counter.
 *
 * Diverges from ens-gateway's store in two ways the plan mandates:
 *   1. No tagging_public_key (account-service has no analog — Q4 scope-per-service).
 *   2. advanceCounter is a single atomic compare-and-swap, not a read-then-write,
 *      closing the TOCTOU replay race in front of a money/identity-signing op
 *      (plan §4.1). rowCount === 0 means the assertion is a replay.
 *
 * The two methods the credential gate reads carry `CredentialStoreUnavailable` on a rejected query,
 * so the gate can answer 503 rather than reporting an outage as a bad credential. `register` does
 * not: enrolment has no verification failure to be confused with.
 */

import type { Pool } from "pg"

import { credentialStoreRead } from "./storeUnavailable.js"

export interface AttestRecord {
  publicKey: string
  counter: number
  createdAt: number
}

export class PgAppAttestStore {
  constructor(private readonly pool: Pool) {}

  async register(keyId: string, publicKey: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_attest_keys (key_id, public_key)
       VALUES ($1, $2)
       ON CONFLICT (key_id) DO UPDATE SET public_key = EXCLUDED.public_key`,
      [keyId, publicKey],
    )
  }

  async getByKeyId(keyId: string): Promise<AttestRecord | undefined> {
    const result = await credentialStoreRead("app-attest key lookup", () =>
      this.pool.query(
        `SELECT public_key, counter, created_at FROM app_attest_keys WHERE key_id = $1`,
        [keyId],
      ),
    )
    if (result.rows.length === 0) return undefined
    const row = result.rows[0]
    return {
      publicKey: row.public_key,
      counter: Number(row.counter),
      createdAt: new Date(row.created_at).getTime(),
    }
  }

  /**
   * Atomic compare-and-swap: advance the counter only if strictly greater than
   * the stored value. Returns true iff advanced; false means replay (or no row).
   */
  async advanceCounter(keyId: string, counter: number): Promise<boolean> {
    const result = await credentialStoreRead("app-attest counter CAS", () =>
      this.pool.query(
        `UPDATE app_attest_keys SET counter = $2 WHERE key_id = $1 AND counter < $2`,
        [keyId, counter],
      ),
    )
    return (result.rowCount ?? 0) > 0
  }
}
