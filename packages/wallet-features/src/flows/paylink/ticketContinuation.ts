import { bestEffort } from "@obsidion/core/errors"
import {
  type Claims,
  commitRegistrationProverTip,
  currentRegistration,
  feeField,
  fundsIn,
  isTerminalRegistrationPhase,
  isTicketSignupCreating,
  loadedRegistrations,
  loadTicketSignupAttempt,
  pastUserClaimLink,
  peekClaimStash,
  peekTicketSignup,
  type Page,
  type RegistrationRoute,
  type PendingRegistrationRecord,
  quoteExpired,
  registrationSpentLink,
  type RegistrationTerms,
  type Session,
  stashTicketSignup,
  type TabStash,
  type TicketDevice,
  type TicketSignupStash,
  updateRegistrationTerms,
  updateTicketSignup,
} from "@obsidion/front-core/headless"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { SpeedDecision } from "../../paylink/registrationSpeed"
import { registrationOffer, signedSchedule } from "../../registration/registrationAsk"
import { readRegistrationStage } from "../registration/registrationStage"
import { linkIdentity } from "./linkIdentity"

export const NAME_SCHEDULE = {
  fee: REGISTRATION_SCHEDULE_DEFAULTS.standard.fee.toString(),
  minDeposit: REGISTRATION_SCHEDULE_DEFAULTS.standard.min.toString(),
}

export function ticketTagWaived(
  marker: TicketSignupStash,
  terms: RegistrationTerms | null | undefined,
): boolean {
  if (!marker.paid) return true
  return terms?.fee !== undefined ? terms.feeWaived === true : marker.feeWaived === true
}

export const ticketSignupRoute = (marker: TicketSignupStash | null): RegistrationRoute =>
  marker?.feeWaived ? "past_user" : "ticket"

export function dropTicketWaiver(stash: TabStash): void {
  const marker = peekTicketSignup(stash)
  if (!marker?.feeWaived) return
  const { feeWaived, ...paid } = marker
  stashTicketSignup(stash, { ...paid, schedule: NAME_SCHEDULE })
}

type TicketReads = Pick<Session, "registrations" | "sipaDeposits" | "withdrawals"> & {
  page: Session["page"] & Pick<Page, "platform">
}

function identityOf(fragment: string): string | null {
  try {
    return linkIdentity(fragment)
  } catch {
    return null
  }
}

function markerFor(
  stash: TabStash,
  terms: RegistrationTerms,
  fragment: string,
): TicketSignupStash | null {
  if (!terms.paylinkId || terms.paylinkId !== identityOf(fragment)) return null
  const stored = {
    ...(terms.paylinkAmount !== undefined ? { amount: terms.paylinkAmount } : {}),
    ...(terms.paylinkSender !== undefined ? { senderTag: terms.paylinkSender } : {}),
  }
  const marker = peekTicketSignup(stash)
  if (marker && marker.fragment === fragment)
    return {
      ...marker,
      amount: marker.amount ?? stored.amount,
      senderTag: marker.senderTag ?? stored.senderTag,
    }
  if (terms.fee === undefined || terms.minDeposit === undefined) return null
  return {
    fragment,
    schedule: { fee: terms.fee, minDeposit: terms.minDeposit },
    ...(terms.paylinkDeposit ? { paid: true as const } : {}),
    ...(terms.paylinkPastUser ? { pastUser: true as const } : {}),
    ...stored,
  }
}

export function boundTicketSignup(
  stash: TabStash,
  terms: RegistrationTerms | null | undefined,
): TicketSignupStash | null {
  const fragment = peekClaimStash(stash)
  if (!terms || fragment === null) return null
  return markerFor(stash, terms, fragment)
}

export function claimPublishesAddress(
  stash: TabStash,
  record: Pick<PendingRegistrationRecord, "terms">,
): boolean {
  return boundTicketSignup(stash, record.terms) !== null
}

export function pendingTicketRegistration(session: Pick<Session, "registrations">): boolean {
  const record = currentRegistration(loadedRegistrations(session.registrations))
  if (!record) return false
  return registrationOffer(record.terms).funding === "paylink"
}

export function ticketSignupRegistration(
  session: Pick<Session, "registrations">,
  fragment: string,
  l2Address?: string,
): PendingRegistrationRecord | null {
  const paylinkId = identityOf(fragment)
  if (!paylinkId) return null
  return (
    [...loadedRegistrations(session.registrations)]
      .sort((a, b) => b.startTime - a.startTime)
      .find(
        (record) =>
          !isTerminalRegistrationPhase(record.phase) &&
          (l2Address === undefined || record.l2Address.toLowerCase() === l2Address.toLowerCase()) &&
          record.terms?.paylinkId === paylinkId,
      ) ?? null
  )
}

export function releaseLinkDeposit(
  session: Pick<Session, "registrations">,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "terms">,
): void {
  if (!record.terms?.paylinkDeposit) return
  void bestEffort("unknown", session.registrations.releaseLink(record.sipaAddress))
}

export function unfundedRegistration(
  session: TicketReads,
  l2Address: string,
  withdrawals: readonly { recipient: string; phase: string }[],
  nowMs: number = session.page.now(),
): { record: PendingRegistrationRecord; schedule: RegistrationSchedule } | null {
  const record = currentRegistration(loadedRegistrations(session.registrations), l2Address)
  if (!record || record.phase !== "awaiting_deposit" || record.fundedAt !== undefined) return null
  if (readRegistrationStage(session, record, withdrawals) !== "reserved" || unpublishable(record))
    return null
  const terms = record.terms ?? null
  const schedule = signedSchedule(terms)
  if (!schedule || quoteExpired(terms, nowMs) || registrationOffer(terms).funding === "paylink")
    return null
  return { record, schedule }
}

export function bindLinkDeposit(
  session: Pick<Session, "registrations"> & { page: Pick<Page, "platform"> },
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "terms">,
  link: { fragment: string; amount?: bigint; senderTag?: string },
  proverTip: bigint,
  speed: "standard" | "faster",
  withdrawalFee: bigint | undefined,
): Promise<void> | undefined {
  if (!record.terms) return undefined
  return updateRegistrationTerms(session.registrations, record, {
    paylinkFunded: true,
    paylinkDeposit: true,
    paylinkId: linkIdentity(link.fragment),
    ...(pastUserClaimLink(session.page.platform.storage.tabStash, link.fragment)
      ? { paylinkPastUser: true }
      : {}),
    ...(link.amount !== undefined ? { paylinkAmount: link.amount.toString() } : {}),
    ...(link.senderTag ? { paylinkSender: link.senderTag } : {}),
    proverTip: proverTip.toString(),
    speed,
    ...feeField(withdrawalFee),
  })
}

export async function commitTicketSpeed(
  tabStash: TabStash,
  registrations: Session["registrations"],
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "terms"> | null,
  decided: SpeedDecision | undefined,
): Promise<void> {
  if (!decided) return
  const { tip, speed, withdrawalFee } = decided
  updateTicketSignup(tabStash, {
    proverTip: tip.toString(),
    speed,
    ...feeField(withdrawalFee),
  })
  if (record) await commitRegistrationProverTip(registrations, record, tip, speed, withdrawalFee)
}

const unpublishable = (record: PendingRegistrationRecord) =>
  !record.broadcast && record.replaced?.broadcastSpent === true

export function ticketSignupCommitted(
  session: Pick<Session, "registrations">,
  fragment: string,
): boolean {
  return ticketSignupRegistration(session, fragment) !== null
}

export function ticketSignupSpent(
  session: Pick<Session, "registrations">,
  fragment: string,
  withdrawals: readonly { recipient: string; phase: string }[],
): boolean {
  const paylinkId = identityOf(fragment)
  return (
    !!paylinkId &&
    registrationSpentLink(loadedRegistrations(session.registrations), paylinkId, withdrawals)
  )
}

export function ticketSignupResumable(
  session: Pick<Session, "registrations"> &
    Pick<TicketDevice, "device"> & { page: { config: { rpId: string } } },
  fragment: string,
): boolean {
  if (ticketSignupCommitted(session, fragment)) return true
  const paylinkId = identityOf(fragment)
  if (!paylinkId) return false
  try {
    const attempt = loadTicketSignupAttempt(session, session.page.config.rpId, paylinkId)
    return attempt !== null && !isTicketSignupCreating(attempt)
  } catch {
    return false
  }
}

export type TicketActivation =
  | { state: "submitted" }
  | { state: "ready"; stash: TicketSignupStash; schedule: RegistrationSchedule }
  | { state: "blocked"; stash: TicketSignupStash | null }
  | { state: "renew"; stash: TicketSignupStash | null }
  | { state: "missing_link" }

function ticketState(
  session: TicketReads,
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  stash: TicketSignupStash | null,
  withdrawals: readonly { recipient: string; phase: string }[],
  nowMs: number,
): TicketActivation | null {
  const offer = registrationOffer(terms)
  if (offer.funding !== "paylink") return null
  const stage = readRegistrationStage(session, record, withdrawals)
  if (stage === "funding" || fundsIn(stage)) return { state: "submitted" }
  if (offer.blocked) return { state: "blocked", stash }
  const schedule = signedSchedule(terms)
  const lapsed = quoteExpired(terms, nowMs)
  if (lapsed || !schedule) return { state: "renew", stash }
  if (!stash) return { state: "missing_link" }
  return { state: "ready", stash, schedule }
}

export function ticketActivation(
  session: TicketReads,
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  withdrawals: readonly { recipient: string; phase: string }[],
  nowMs: number = session.page.now(),
): TicketActivation | null {
  const stash = boundTicketSignup(session.page.platform.storage.tabStash, terms)
  return ticketState(session, record, terms, stash, withdrawals, nowMs)
}

export interface TicketSignupContinuation {
  stash: TicketSignupStash
  record: PendingRegistrationRecord
  activation: Exclude<TicketActivation, { state: "missing_link" }>
}

export function ticketSignupContinuation(
  session: TicketReads,
  fragment: string,
  l2Address: string | undefined,
  withdrawals: readonly { recipient: string; phase: string }[],
  nowMs: number = session.page.now(),
): TicketSignupContinuation | null {
  if (l2Address === undefined) return null
  const record = currentRegistration(loadedRegistrations(session.registrations), l2Address)
  if (!record) return null
  const sipa = record.sipaAddress.toLowerCase()
  const burnFunded = withdrawals.some(
    (w) => w.recipient.toLowerCase() === sipa && w.phase !== "failed",
  )
  if (fundsIn(readRegistrationStage(session, record, withdrawals)) && !burnFunded) return null
  const terms = record.terms ?? null
  const stash = terms && markerFor(session.page.platform.storage.tabStash, terms, fragment)
  if (!stash) return null
  const activation = ticketState(session, record, terms, stash, withdrawals, nowMs)
  if (!activation || activation.state === "missing_link") return null
  return { stash, record, activation }
}

export function openTicketClaimReview(
  session: Pick<Session, "registrations"> & {
    page: Pick<Page, "platform">
    claims: Pick<Claims, "request">
  },
): boolean {
  const stash = peekClaimStash(session.page.platform.storage.tabStash)
  if (!stash || !ticketSignupCommitted(session, stash)) return false
  session.claims.request(stash)
  return true
}
