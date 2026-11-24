import { selectSipaDeposit } from "../deposits/sipaDeposits"
import { isUnfundedSipaDeposit } from "../deposits/sipaDepositTransition"
import type { Session } from "../session/session"
import type { PendingRegistrationRecord } from "./registrationRecord"
import { loadedRegistrations } from "./registrationReads"
import { currentRegistration } from "./registrations"

/** What the feed's registration reads: the session's records and deposits. */
type FeedReads = Pick<Session, "registrations" | "sipaDeposits" | "identity">

const depositOf = (own: FeedReads, sipa: string) =>
  selectSipaDeposit(own.sipaDeposits.view.get(), sipa)

/**
 * The deposit was recovered and the registration is waiting for payment again, so the feed shows
 * the returned funds and the registration as two rows.
 */
export function refundedAwaitingPayment(
  own: FeedReads,
  record: PendingRegistrationRecord,
): boolean {
  const deposit = depositOf(own, record.sipaAddress)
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
export function registrationForFeed(own: FeedReads): PendingRegistrationRecord | null {
  const identity = own.identity.get().value
  if (!identity) return null
  const mine = (r: PendingRegistrationRecord) =>
    r.l2Address.toLowerCase() === identity.address.toLowerCase()
  const records = loadedRegistrations(own.registrations)
  const speaking =
    currentRegistration(records, identity.address) ??
    [...records]
      .sort((a, b) => b.startTime - a.startTime)
      .find((r) => r.phase === "confirmed" && mine(r)) ??
    null
  if (!speaking) return null
  const deposit = depositOf(own, speaking.sipaAddress)
  return !deposit || isUnfundedSipaDeposit(deposit) || refundedAwaitingPayment(own, speaking)
    ? speaking
    : null
}
