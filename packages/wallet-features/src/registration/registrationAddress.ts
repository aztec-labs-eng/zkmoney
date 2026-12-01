import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"

/**
 * Whether a registration's address waits before any surface offers it: this browser holds a passkey
 * no authenticator returns (a backup, or a sign-up passkey that stores nothing), and only the
 * recovery entries its broadcast writes let another browser rebuild the address. It waits until the
 * broadcast job at `deposit` has landed; a sent broadcast may never be mined. It waits on nothing
 * where no job will ever land: an address whose predecessor spent the one-shot rail is never
 * broadcast, and a sent broadcast with no job was published by an earlier build, outside the ledger.
 * Read it once the deposits have loaded.
 */
export function selectRegistrationAddressWithheld(
  record: PendingRegistrationRecord,
  deposit: Pick<SipaDeposit, "broadcast"> | undefined,
): boolean {
  if (record.backup === undefined && record.nonDiscoverable !== true) return false
  if (record.replaced?.broadcastSpent === true) return false
  const job = deposit?.broadcast
  if (!job) return !record.broadcast
  return job.state !== "landed"
}
