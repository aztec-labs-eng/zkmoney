import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"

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
