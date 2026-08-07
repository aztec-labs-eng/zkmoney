import type { PoolClient } from "pg"

/**
 * ROLLBACK that never throws, so a teardown failure on a broken connection cannot displace the
 * error that aborted the transaction. Returns whether the rollback succeeded — the caller's
 * destroy signal.
 */
export async function rollbackQuietly(client: PoolClient): Promise<boolean> {
  try {
    await client.query("ROLLBACK")
    return true
  } catch {
    return false
  }
}
