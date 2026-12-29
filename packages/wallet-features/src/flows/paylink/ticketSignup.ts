/**
 * A ticket signup's steps outside its screen: the marker its link's choice stashes, the split's
 * quote, the account binding around its passkey's creation, and what a claim's outcome does to the
 * link. They take the session and the device, so a page with no signup screen can run them.
 */
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  beginTicketSignupAccount,
  clearTicketSignup,
  completeTicketSignupAccount,
  loadTicketSignupAccount,
  loadTicketSignupAttempt,
  peekTicketSignup,
  restartTicketSignupAccount,
  saveTicketSignupAccount,
  ticketSignupFunding,
  type GoldenTicketOffer,
  type Page,
  type TicketDevice,
  type TicketSignupAccount,
  type TicketSignupAttempt,
  type TicketSignupCreating,
  type TicketSignupStash,
  WalletError,
} from "@obsidion/front-core/headless"
import type { LinkDeposit } from "../../paylink/linkDeposit"
import { paylinkSignupQuote, type PaylinkSignupQuote } from "../../paylink/paylinkSignupQuote"
import { ticketSplitFigures } from "../../paylink/ticketSplit"
import type { PaymentLink } from "../../paylink/types"
import { wireTermsFundTicket } from "../../registration/registrationAsk"
import { abandonPendingRegistration } from "../registration/abandonRegistration"
import { linkIdentity } from "./linkIdentity"
import { NAME_SCHEDULE } from "./ticketContinuation"

/** A past user's schedule, base units: the earned grant's, which the link pays as any name's. */
const PAST_USER_SCHEDULE = {
  fee: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee.toString(),
  minDeposit: REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min.toString(),
}

/**
 * The marker a signup from the link `fragment` stashes: how the link pays for the name, and what
 * the reads of the link found, which Home claims off rather than waiting on its own read. A past
 * user's grant goes first, then the name's own price, then the ticket on `offer`.
 */
export function ticketSignupMarker(i: {
  fragment: string
  link: Pick<
    PaymentLink,
    "memo" | "senderTag" | "claimableFrom" | "claimableUntil" | "tokenAddress" | "txHash"
  >
  /** The note's amount in base units, as the link's reads found it. */
  amount: string | undefined
  offer: GoldenTicketOffer | null
  /** The link pays the name's own price. */
  paid: boolean
  /** The past-user check handed the link out. */
  pastUser: boolean
  /** That check's grant still makes the name free. */
  waived: boolean
}): TicketSignupStash {
  const { fragment, link, amount, offer, paid, pastUser, waived } = i
  return {
    fragment,
    ...(waived
      ? {
          paid: true as const,
          pastUser: true as const,
          feeWaived: true as const,
          schedule: PAST_USER_SCHEDULE,
        }
      : pastUser
      ? { paid: true as const, pastUser: true as const, schedule: NAME_SCHEDULE }
      : paid || !offer
      ? { paid: true as const, schedule: NAME_SCHEDULE }
      : { threshold: offer.threshold, schedule: offer.schedule }),
    ...(link.memo ? { memo: link.memo } : {}),
    ...(link.senderTag ? { senderTag: link.senderTag } : {}),
    amount,
    ...(link.claimableFrom != null ? { claimableFrom: link.claimableFrom } : {}),
    ...(link.claimableUntil != null ? { claimableUntil: link.claimableUntil } : {}),
    ...(link.tokenAddress ? { tokenAddress: link.tokenAddress } : {}),
    ...(link.txHash ? { txHash: link.txHash } : {}),
  }
}

/**
 * What the link pays to the registration and what the person receives. Undefined while a figure is
 * missing.
 */
export function ticketSplitQuote(
  i: Parameters<typeof ticketSplitFigures>[0],
): PaylinkSignupQuote | undefined {
  const figures = ticketSplitFigures(i)
  return figures && paylinkSignupQuote({ ...figures, funding: ticketSignupFunding(figures) })
}

/** This link's attempt on the device: a creation in flight, or the account it bound. */
export function ticketSignupAttempt(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
): TicketSignupAttempt | null {
  return loadTicketSignupAttempt(own, rpId, linkIdentity(fragment))
}

/**
 * The account an earlier try bound this link's signup to: a retry signs in to it instead of
 * creating another passkey. Throws `onboarding.passkeyUnfinished` while a creation is unfinished.
 */
export function boundTicketAccount(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
): TicketSignupAccount | null {
  return loadTicketSignupAccount(own, rpId, linkIdentity(fragment))
}

/** The binding a claim retry continues, which must name the keys' account. */
export function ticketAccountFor(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
  address: string,
): TicketSignupAccount {
  const binding = boundTicketAccount(own, rpId, fragment)
  if (!binding || binding.l2Address.toLowerCase() !== address.toLowerCase())
    throw new WalletError("onboarding.signupUnsaved")
  return binding
}

/** Keeps the tag a retry claims on its binding. */
export async function retagTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  binding: TicketSignupAccount,
  tag: string,
): Promise<void> {
  if (binding.tag !== tag)
    await saveTicketSignupAccount(own, rpId, linkIdentity(fragment), { ...binding, tag })
}

/** Clears the attempt a closed prompt left, so another creation can begin. */
export function restartTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  attemptId: string,
): Promise<void> {
  return restartTicketSignupAccount(own, rpId, linkIdentity(fragment), attemptId)
}

/** A ticket signup's passkey creation, saved before its authenticator opens. */
export interface TicketAccountCreation {
  attempt: TicketSignupCreating
  /** Binds the link to the account the creation saved; resolves once the binding is saved. */
  complete(account: TicketSignupAccount): Promise<void>
}

/**
 * Saves a ticket signup's intent before its passkey's authenticator opens. The attempt
 * `restarting` names, which a closed prompt left, is cleared first. `onAttempt` sees each saved
 * change, a cleared attempt as null.
 */
export async function beginTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  tag: string,
  {
    restarting,
    onAttempt,
  }: { restarting?: string; onAttempt?(attempt: TicketSignupAttempt | null): void } = {},
): Promise<TicketAccountCreation> {
  if (restarting) {
    await restartTicketAccount(own, rpId, fragment, restarting)
    onAttempt?.(null)
  }
  const ticketId = linkIdentity(fragment)
  const attempt = await beginTicketSignupAccount(own, rpId, ticketId, tag)
  onAttempt?.(attempt)
  return {
    attempt,
    complete: (account) =>
      completeTicketSignupAccount(own, rpId, ticketId, attempt.attemptId, account),
  }
}

/**
 * What a ticket signup's pending claim does to its link. A link that pays the name's deposit stays
 * for Home's claim, and one that cannot cover it is claimed on Home as any other. Terms no ticket
 * funds abandon the registration (`registration.ticketRefused`), unless tickets paused: the signed
 * price stands, the link is claimed on Home as any other, and this resolves true.
 */
export async function settleTicketClaim(
  session: Parameters<typeof abandonPendingRegistration>[0] & {
    page: Pick<Page, "platform">
  },
  outcome: {
    claim: Pick<NameClaimResponse, "terms">
    ticketUnavailable?: true
    depositLink?: LinkDeposit
  },
): Promise<boolean> {
  const { tabStash } = session.page.platform.storage
  const ticket = peekTicketSignup(tabStash)
  if (ticket?.paid) {
    if (!outcome.depositLink) clearTicketSignup(tabStash)
    return false
  }
  if (!ticket || wireTermsFundTicket(outcome.claim.terms)) return false
  if (!outcome.ticketUnavailable) {
    await abandonPendingRegistration(session)
    throw new WalletError("registration.ticketRefused")
  }
  clearTicketSignup(tabStash)
  return true
}
