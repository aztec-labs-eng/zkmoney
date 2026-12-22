import type { WalletIdentity } from "../account/identity"
import { selectSipaDeposit, type SipaDeposit } from "../deposits/sipaDeposits"
import { isUnfundedSipaDeposit } from "../deposits/sipaDepositTransition"
import type { RecordSet } from "../store/persistentStore"
import type { PendingRegistrationRecord } from "./registrationRecord"
import { currentRegistration } from "./registrations"

type FeedReads = {
  registrations: readonly PendingRegistrationRecord[]
  sipaDeposits: RecordSet<SipaDeposit>
  identity: WalletIdentity | null
}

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
