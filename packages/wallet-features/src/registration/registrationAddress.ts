import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"

/**
 * Whether a registration's address waits before any surface offers it: its sign-up passkey or its
 * backup stores nothing, so another browser finds that passkey only through the tag's credential
 * list, which the address's broadcast writes. A discoverable backup does not hold it back: its
 * pointer rides the same broadcast, but losing it would take a lost sign-up passkey and a broadcast
 * that never lands, both at once. It waits until the broadcast job at `deposit` has landed; a sent
 * broadcast may never be mined. A job that landed once and was republished, because the address was
 * paid again, already wrote the list, so it waits no more. It waits on nothing where no job will
 * ever land: an address whose predecessor spent the broadcast rail is never broadcast, and a sent
 * broadcast with no job was published by an earlier build, outside the ledger. Until the deposits
 * have `loaded`, it waits: the job is not known yet.
 */
export function selectRegistrationAddressWithheld(
  record: PendingRegistrationRecord,
  deposit: Pick<SipaDeposit, "broadcast"> | undefined,
  loaded: boolean,
): boolean {
  if (record.nonDiscoverable !== true && record.backup?.nonDiscoverable !== true) return false
  if (record.replaced?.broadcastSpent === true) return false
  if (!loaded) return true
  const job = deposit?.broadcast
  if (!job) return !record.broadcast
  return job.state !== "landed" && job.republishSince === undefined
}
