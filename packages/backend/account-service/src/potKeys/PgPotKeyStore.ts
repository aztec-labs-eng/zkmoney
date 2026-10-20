import type { Pool } from "pg"

import type { PotKeyRecord, PotKeyStore } from "./router.js"

export class PgPotKeyStore implements PotKeyStore {
  constructor(private readonly pool: Pool) {}

  async put(record: PotKeyRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pot_keys (bootstrap, chain_id, pubkey, signature, key_signature)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (bootstrap) DO UPDATE SET
         chain_id = EXCLUDED.chain_id,
         pubkey = EXCLUDED.pubkey,
         signature = EXCLUDED.signature,
         key_signature = EXCLUDED.key_signature,
         updated_at = now()`,
      [record.bootstrap, record.chainId, record.pubkey, record.signature, record.keySignature],
    )
  }

  async get(bootstrap: string): Promise<PotKeyRecord | null> {
    const { rows } = await this.pool.query<{
      bootstrap: string
      chain_id: string
      pubkey: string
      signature: string
      key_signature: string
    }>(
      `SELECT bootstrap, chain_id, pubkey, signature, key_signature FROM pot_keys WHERE bootstrap = $1`,
      [bootstrap],
    )
    const row = rows[0]
    if (!row) return null
    return {
      bootstrap: row.bootstrap,
      chainId: Number(row.chain_id),
      pubkey: row.pubkey,
      signature: row.signature,
      keySignature: row.key_signature,
    }
  }
}
