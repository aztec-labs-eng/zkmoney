import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"

/**
 * Whether a registration's address waits before any surface offers it: this browser holds a passkey
 * no authenticator returns (a backup, or a sign-up passkey that stores nothing), and only the
 * recovery entries its broadcast writes let another browser rebuild the address. It waits until the
 * broadcast job at `deposit` has landed; a sent broadcast may never be mined. An address whose
 * predecessor spent the one-shot rail is never broadcast, so it waits on nothing.
 */
export function selectRegistrationAddressWithheld(
  record: PendingRegistrationRecord,
  deposit: Pick<SipaDeposit, "broadcast"> | undefined,
): boolean {
  if (record.backup === undefined && record.nonDiscoverable !== true) return false
  if (record.replaced?.broadcastSpent === true) return false
  return deposit?.broadcast?.state !== "landed"
}
