/**
 * Cross-process serialization for the account deploy. The in-process NonceLock only
 * orders the bundler EOA's txs within one process; two replicas can still both predict
 * the same CREATE2 account, both see no code, and race deployAccount into a collision. A
 * transaction-scoped Postgres advisory lock keyed by the predicted account closes
 * that race across every process sharing the DB.
 */

import type { Client, Pool } from "pg"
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

/** The single-driver lease key — one fixed, arbitrary int across the deployment; only one holder at a time. */
export const DRIVER_LEASE_KEY = 0x0b51d10

/**
 * A process-lifetime advisory lease held on a DEDICATED connection: exactly one task across every
 * process sharing the DB can hold it, so the registration driver has a single L1-submitter. Held
 * via SESSION-scoped `pg_advisory_lock` (not xact-scoped), so it survives across transactions and
 * auto-releases only when this connection ends.
 *
 * The `lost` flag latches the moment the lease connection errors or ends: a dropped connection
 * silently auto-releases the lock at the DB while THIS process may keep running, which would
 * otherwise restore two submitters. The driver re-checks `lost` before signing and immediately
 * before every broadcast (nothing awaited between the final check and the send), and halts on it.
 */
export interface DriverLease {
  /** Block until the lock is granted — the incoming task waits here until the draining task releases. */
  acquire(): Promise<void>
  /** Graceful hand-off on shutdown, so the next task's `acquire` unblocks without waiting for a timeout. */
  release(): Promise<void>
  /** Latched true once the lease connection dropped — the driver treats this as fatal and stops. */
  readonly lost: boolean
}

/**
 * Wrap an already-connected DEDICATED `pg.Client` (never a pooled connection — the lease must not be
 * recycled) as a driver lease. The caller owns the client's connect/end lifecycle.
 */
export function createDriverLease(client: Client, key: number = DRIVER_LEASE_KEY): DriverLease {
  let lost = false
  const markLost = (): void => {
    lost = true
  }
  client.on("error", markLost)
  client.on("end", markLost)
  return {
    get lost() {
      return lost
    },
    async acquire() {
      // Blocks in Postgres until the lock is free (the prior holder's release / connection drop).
      await client.query("SELECT pg_advisory_lock($1)", [key])
    },
    async release() {
      await client.query("SELECT pg_advisory_unlock($1)", [key])
    },
  }
}
