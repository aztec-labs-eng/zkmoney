/**
 * Cross-process serialization for the account deploy. The in-process NonceLock only
 * orders the bundler EOA's txs within one process; two replicas can still both predict
 * the same CREATE2 account, both see no code, and race deployAccount into a collision. A
 * transaction-scoped Postgres advisory lock keyed by the predicted account closes
 * that race across every process sharing the DB.
 */

import type { Pool } from "pg"
import type { Address } from "viem"

export type AccountLock = <T>(account: Address, fn: () => Promise<T>) => Promise<T>

/**
 * Run `fn` while holding a `pg_advisory_xact_lock` keyed by `account`. The lock is
 * transaction-scoped, so it auto-releases on COMMIT/ROLLBACK — a crash mid-deploy
 * frees it rather than wedging the account forever. `hashtext` folds the address into
 * int4 space; an occasional collision over-serializes two unrelated accounts (safe),
 * never under-serializes. Contention is bounded by the per-account onboarding rate,
 * not request volume, so holding one pooled connection for the deploy+upgrade is fine.
 */
export function withAccountLock(pool: Pool): AccountLock {
  return async <T>(account: Address, fn: () => Promise<T>): Promise<T> => {
    const client = await pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [account.toLowerCase()])
      const result = await fn()
      await client.query("COMMIT")
      return result
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }
}
