import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"

/**
 * Whether a registration's address waits before any surface offers it. The address commits to the
 * whole passkey set and the signed fee, which only the recovery entries keep: a browser cleared
 * before they land could not reach it again, whatever its passkeys store. The address's first
 * broadcast posts them, so it waits until the broadcast job at `deposit` has landed; a sent
 * broadcast may never be mined. A job that landed once and was republished, because the address was
 * paid again, already posted them, so it waits no more. It waits on nothing where no job will ever
 * land: an address whose predecessor spent the broadcast rail is never broadcast, and a sent
 * broadcast with no job was published by an earlier build, outside the ledger.
 *
 * No sweep this wallet signs lands at an address another factory minted, so one is never offered:
 * a retired address, and a `foreign` one, which the deployment is not known to mint. Until the
 * deposits have `loaded`, it waits: neither the job nor the address's factory is known yet.
 */
export function selectRegistrationAddressWithheld(
  record: PendingRegistrationRecord,
  deposit: Pick<SipaDeposit, "broadcast"> | undefined,
  loaded: boolean,
  foreign: boolean,
): boolean {
  if (record.retiredAt !== undefined || foreign || !loaded) return true
  if (record.replaced?.broadcastSpent === true) return false
  const job = deposit?.broadcast
  if (!job) return !record.broadcast
  return job.state !== "landed" && job.republishSince === undefined
}
