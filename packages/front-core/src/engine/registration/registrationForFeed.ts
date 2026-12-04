import type { WalletIdentity } from "../account/identity"
import { selectSipaDeposit, type SipaDeposit } from "../deposits/sipaDeposits"
import { isUnfundedSipaDeposit } from "../deposits/sipaDepositTransition"
import type { RecordSet } from "../store/persistentStore"
import type { PendingRegistrationRecord } from "./registrationRecord"
import { currentRegistration } from "./registrations"

/** What the feed's registration reads, as loaded: the session's records, deposits and identity. */
type FeedReads = {
  registrations: readonly PendingRegistrationRecord[]
  sipaDeposits: RecordSet<SipaDeposit>
  identity: WalletIdentity | null
}

/**
 * The deposit was recovered and the registration is waiting for payment again, so the feed shows
 * the returned funds and the registration as two rows.
 */
export function refundedAwaitingPayment(
  sipaDeposits: RecordSet<SipaDeposit>,
  record: PendingRegistrationRecord,
): boolean {
  const deposit = selectSipaDeposit(sipaDeposits, record.sipaAddress)
  return (
    deposit?.phase === "recovered" &&
    record.phase === "awaiting_deposit" &&
    record.fundedAt === undefined
  )
}

/**
 * The active wallet's registration the feed should still speak for: the open one, else the latest
 * confirmed one — unless the SIPA rail has taken the deposit over (its record holds the funds; from
 * there the rail's own deposit row and detail show, as for any deposit, instead of a duplicate).
 * A registration whose deposit was recovered speaks again while it waits for payment.
 */
export function registrationForFeed({
  registrations,
  sipaDeposits,
  identity,
}: FeedReads): PendingRegistrationRecord | null {
  if (!identity) return null
  const mine = (r: PendingRegistrationRecord) =>
    r.l2Address.toLowerCase() === identity.address.toLowerCase()
  const speaking =
    currentRegistration(registrations, identity.address) ??
    [...registrations]
      .sort((a, b) => b.startTime - a.startTime)
      .find((r) => r.phase === "confirmed" && mine(r)) ??
    null
  if (!speaking) return null
  const deposit = selectSipaDeposit(sipaDeposits, speaking.sipaAddress)
  return !deposit ||
    isUnfundedSipaDeposit(deposit) ||
    refundedAwaitingPayment(sipaDeposits, speaking)
    ? speaking
    : null
}
