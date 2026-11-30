/**
 * What the pending step and the deposit detail say about a registration once a redeploy retires its
 * address, or once the address it replaced spent the account's one broadcast. Each is a Selector
 * over records the views already hold.
 */
import {
  canManualRegistrationSweep,
  isRegistrationEscalated,
  registrationAddressPublished,
  registrationAt,
  type PendingRegistrationRecord,
  type RecordSet,
  type SipaDeposit,
  type SipaSweepBlocker,
} from "@obsidion/front-core/headless"

/**
 * Age past which a funded-but-unconfirmed claim warrants the retry lead and the urgency copy.
 * Presentation only; the machine guards the claim budget. A record still waiting for its deposit is
 * never "stuck": the user has to send it.
 */
export const PENDING_URGENCY_MS = 5 * 60_000

/**
 * Whether the registration address's balance has been read, so an empty one is known to be empty.
 * The pending entry waits for it before it offers a replacement.
 */
export function registrationDepositRead(
  deposit: Pick<SipaDeposit, "observedFrom"> | null | undefined,
): boolean {
  return deposit?.observedFrom !== undefined
}

/**
 * Whether the pending step watches the address's balance: while a manual sweep may still move it,
 * and while a retired one is unswept, since its refund action reads what the address holds now.
 */
export function registrationDepositWatched(
  record: Pick<PendingRegistrationRecord, "phase" | "sweptAt" | "sweepTxHash" | "retiredAt">,
): boolean {
  if (record.retiredAt !== undefined) return record.sweptAt === undefined
  return canManualRegistrationSweep(record)
}

/**
 * Whether a deposit sits at a registration address a redeploy retired: undefined for a registration
 * deposit while the registrations are unread or unreadable, since the answer decides whether to
 * advise sending more. A plain deposit's address is never a registration's.
 */
export function depositAddressRetired(
  registrations: RecordSet<PendingRegistrationRecord>,
  deposit: Pick<SipaDeposit, "sipaAddress" | "intent">,
): boolean | undefined {
  if (deposit.intent !== "registration") return false
  if (!registrations.loaded || registrations.failed) return undefined
  return registrationAt(registrations.records, deposit.sipaAddress)?.retiredAt !== undefined
}

/**
 * Which line the retired step's restart shows: once the retired address was published, its
 * replacement can never be, so the line names the manual sweep.
 */
export function retiredRestart(record: PendingRegistrationRecord): "manual" | "plain" {
  return registrationAddressPublished(record) ? "manual" : "plain"
}

export interface ManualSweepFacts {
  record: Pick<PendingRegistrationRecord, "replaced">
  registrations: RecordSet<PendingRegistrationRecord>
  /** The deposit has arrived, held in custody, seen or admitted. */
  arrived: boolean
  /** Why the sweep is held, when it is. */
  blocker?: Pick<SipaSweepBlocker, "kind">
}

/**
 * The line above Sweep manually on the pending step: why the sweep waits once the deposit is in,
 * that it is ready, or what to send first. A replacement for a retired address names no price.
 */
export function manualSweepLine(
  facts: ManualSweepFacts,
): "capacity" | "tooLarge" | "sweep" | "fundRetired" | "fund" {
  if (facts.arrived && facts.blocker)
    return facts.blocker.kind === "capacity" ? "capacity" : "tooLarge"
  if (facts.arrived) return "sweep"
  const replaced = facts.record.replaced
  const predecessor = replaced && registrationAt(facts.registrations.records, replaced.sipaAddress)
  if (predecessor?.retiredAt !== undefined) return "fundRetired"
  return "fund"
}

export interface PendingNudgeFacts {
  record: PendingRegistrationRecord | null
  openPending: boolean
  custodyHeld: boolean
  paylinkStashed: boolean
  quoteExpired: boolean
  needsRefund: boolean
  replaceUnfunded: boolean
  nowMs: number
}

/**
 * The pending step's nudges: whether the claim reads as late, and whether a retry can help. Neither
 * applies once the replaced address spent the broadcast: no broadcast is ever coming, and only the
 * manual sweep finishes the address. A ticket's address is published by its claim, never by a retry.
 */
export function pendingNudges(facts: PendingNudgeFacts): { urgent: boolean; retry: boolean } {
  const { record } = facts
  if (!facts.openPending || record === null || record.replaced?.broadcastSpent === true)
    return { urgent: false, retry: false }
  const unpublished = !record.broadcast && !facts.paylinkStashed
  const urgent =
    (facts.custodyHeld || unpublished) && facts.nowMs - record.startTime > PENDING_URGENCY_MS
  const retry =
    !facts.quoteExpired &&
    !facts.needsRefund &&
    !facts.replaceUnfunded &&
    (unpublished || isRegistrationEscalated(record, facts.nowMs) || urgent)
  return { urgent, retry }
}
