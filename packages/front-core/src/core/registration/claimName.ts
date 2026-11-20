/**
 * Claiming a tag at signup: the refunded or replaced record's checks, the paylink ticket, then the
 * registration session, with what its checkpoint makes durable. Each front builds the deps (its
 * account service, chain reads, ticket and asks); the outcome and its refusals are the same for both.
 */
import { decodePaylinkInline, type ObsidionAccount } from "@obsidion/sdk"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { NameClaimResponse, RegistrationSchedule } from "@obsidion/core/types"
import type { NameClaims } from "../../engine/account/nameClaims"
import type {
  PendingRegistrationRecord,
  RegistrationRoute,
  RegistrationTerms,
} from "../../engine/registration/registrationRecord"
import type { RegistrationStore } from "../../engine/registration/registrations"
import { goldenTicketCoverage } from "../../oxide/goldenTicketFunding"
import {
  startOxideRegistrationSession,
  type NameTakenReason,
  type OxideRegistrationSessionDeps,
  type OxideRegistrationStage,
  type RegistrationBroadcastPayload,
} from "../../oxide/oxideRegistration"
import type { RegistrationRecovery } from "../../oxide/registrationRefunds"
import { paylinkIdentity } from "../services/paylink/paylinkIdentity"
import { refundedEntry } from "./admission"
import { assertEarnedQuote } from "./earnedQuote"
import { wireTermsFundLink, wireTermsFundTicket, type RegistrationAsks } from "./registrationAsk"
import { receivedClaimTerms } from "./registrationTerms"

/**
 * The tag cannot be claimed, and why. The reason decides where the user goes next, so it survives
 * as far as the copy rather than collapsing into one failure.
 */
export class NameTakenError extends Error {
  constructor(readonly reason: NameTakenReason, readonly handle: string) {
    super(`@${handle} is already taken`)
    this.name = "NameTakenError"
  }
}

/**
 * `custody` means onboarding may complete: the registration is confirmed on-chain. The deferred
 * setup recovers the claim witness from the Registry's `NameClaimed` log, never from this session.
 * `pending` is resumable, never a failure — the durable record carries the state, and the UI shows
 * in-progress copy.
 */
export type ClaimTagOutcome =
  | { kind: "custody"; confirmed: true; oxideAccount: string }
  /** `claim` is the fresh NameClaim (+ optional fee waiver) the deposit screen renders — in memory
   *  only, same as the session result it comes from; a resumed record has no claim to show. */
  | {
      kind: "pending"
      oxideAccount: string
      claim: NameClaimResponse
      /** The network paused paylink tickets before this signup's was redeemed; `claim.terms` say
       *  whether one redeemed earlier still priced it. */
      ticketUnavailable?: true
      /** The stashed link funds the signed deposit: its claim on Home pays the registration. */
      depositLink?: LinkDeposit
    }

/** How a ticket-funded signup's redemption went before its claim was signed. */
export type TicketRedemption = "none" | "redeemed" | "unavailable"

/** The registration session's stages, plus a ticket signup's proof and the NameClaim after it. */
export type SignupStage = OxideRegistrationStage | "ticket_prove" | "reserve"

export const isRegistrationStage = (stage: SignupStage): stage is OxideRegistrationStage =>
  stage === "derive" || stage === "claim" || stage === "broadcast"

/**
 * What a registration checkpoint makes durable beside its record: the quote, and the link whose
 * ticket the quote honors. A reopen finds the registration this link funds by that identity, and
 * never proves or claims again for it.
 */
export function checkpointRegistrationTerms(
  claim: NameClaimResponse,
  opts: {
    earnedExpected: boolean
    ticket: SignupTicket | null
    /** The link, when its note covers these terms' deposit (`linkCoversDeposit`). */
    depositLink?: LinkDeposit
  },
  reportShortAsk: (schedule: RegistrationSchedule) => void,
): RegistrationTerms {
  const ticket = opts.ticket && wireTermsFundTicket(claim.terms) ? opts.ticket : null
  return {
    ...receivedClaimTerms(claim, reportShortAsk),
    ...(opts.earnedExpected ? { earnedExpected: true } : {}),
    ...(ticket
      ? {
          paylinkFunded: true,
          paylinkId: paylinkIdentity(decodePaylinkInline(ticket.fragment)),
          ...(ticket.amount !== undefined ? { paylinkAmount: ticket.amount } : {}),
          ...(ticket.senderTag ? { paylinkSender: ticket.senderTag } : {}),
          ...(ticket.proverTip !== undefined ? { proverTip: ticket.proverTip } : {}),
          ...(ticket.speed !== undefined ? { speed: ticket.speed } : {}),
          ...(ticket.withdrawalFee !== undefined ? { withdrawalFee: ticket.withdrawalFee } : {}),
        }
      : opts.depositLink
      ? {
          paylinkFunded: true,
          paylinkId: paylinkIdentity(decodePaylinkInline(opts.depositLink.fragment)),
          paylinkDeposit: true,
          paylinkAmount: opts.depositLink.amount.toString(),
          ...(opts.depositLink.senderTag ? { paylinkSender: opts.depositLink.senderTag } : {}),
          proverTip: opts.depositLink.proverTip.toString(),
          ...(opts.depositLink.speed ? { speed: opts.depositLink.speed } : {}),
          ...(opts.depositLink.withdrawalFee !== undefined
            ? { withdrawalFee: opts.depositLink.withdrawalFee }
            : {}),
        }
      : {}),
  }
}

/** A ticket-funded signup's paylink, as far as its checkpoint records it. */
export interface SignupTicket {
  fragment: string
  /** The note's amount, base units, once the witness read it. */
  amount?: string
  senderTag?: string
  /** The prover tip the split committed to before the terms exist, base units. */
  proverTip?: string
  /** The speed the split committed to with it. */
  speed?: "standard" | "faster"
  /** The withdrawal fee that split was priced with, base units. */
  withdrawalFee?: string
}

/** A link with no ticket for this signup, which pays the name's own deposit when it covers it. */
export interface LinkDeposit {
  fragment: string
  /** The note, base units. */
  amount: bigint
  /** The prover tip the split committed, base units, and the speed with it. */
  proverTip: bigint
  speed?: "standard" | "faster"
  /** The withdrawal fee the split was priced with, base units. */
  withdrawalFee?: string
  /** The link creator's verified tag. */
  senderTag?: string
}

/**
 * The note covers the signed deposit, the executor's fee and the committed prover tip with something
 * left: the rule a ticket's burn is held to. Unpriced terms or an unread fee cover nothing.
 */
export async function linkCoversDeposit(
  link: LinkDeposit,
  terms: NameClaimResponse["terms"],
  readWithdrawalFee: () => Promise<bigint>,
): Promise<boolean> {
  if (!terms || !wireTermsFundLink(terms)) return false
  const withdrawalFee = await bestEffort("unknown", readWithdrawalFee())
  if (withdrawalFee === undefined) return false
  const schedule = { fee: BigInt(terms.fee), min: BigInt(terms.minDeposit) }
  return goldenTicketCoverage(link.amount, schedule, link.proverTip, withdrawalFee).covers
}

/** What a claim reads and writes beside its request. */
export interface ClaimDeps {
  registrations: Pick<RegistrationStore, "apply">
  nameClaims: Pick<NameClaims, "put">
  recovery: Pick<RegistrationRecovery, "assertRefunded" | "assertUnfunded" | "reopen">
  /** Where the session's own payload waits for the address's first broadcast. */
  payloads: Pick<Map<string, RegistrationBroadcastPayload>, "set">
  /** The registration session's deps, built once any inbound invite is settled. */
  sessionDeps(
    onStage?: (stage: OxideRegistrationStage) => void,
  ): Promise<OxideRegistrationSessionDeps>
  /** Redeems the signup's ticket, if it carries one. */
  redeemTicket(onProving: () => void): Promise<TicketRedemption>
  withdrawalFee(): Promise<bigint>
  /** What a registration of each kind is asked to deposit on this front. */
  asks: RegistrationAsks
  /** Told each signed schedule as it arrives, so a front can flag one its ask does not cover. */
  reportShortAsk(schedule: RegistrationSchedule): void
}

export interface ClaimRequest {
  handle: string
  keys: { account: Pick<ObsidionAccount, "getAddress"> }
  onStage?: (stage: SignupStage) => void
  requireEarnedQuote?: boolean
  refundedRecord?: PendingRegistrationRecord
  replacedRecord?: PendingRegistrationRecord
  ticket: SignupTicket | null
  linkDeposit?: LinkDeposit
  route?: RegistrationRoute
}

/**
 * Claims `handle`: a refunded or replaced record's checks, the ticket, then the registration
 * session, whose checkpoint closes the old record.
 */
export async function claimWith(deps: ClaimDeps, request: ClaimRequest): Promise<ClaimTagOutcome> {
  const { handle, keys, onStage, requireEarnedQuote = false, refundedRecord } = request
  const { replacedRecord, ticket, linkDeposit, route } = request
  let ticketUnavailable = false
  let entry: PendingRegistrationRecord["refundedEntry"]
  if (refundedRecord) {
    if (
      handle !== refundedRecord.tag ||
      keys.account.getAddress().toString() !== refundedRecord.l2Address
    ) {
      throw new WalletError("registration.restartWrongWallet")
    }
    const refund = await deps.recovery.assertRefunded(refundedRecord)
    entry = refundedEntry(refundedRecord, refund, deps.asks)
  }
  const session = await deps.sessionDeps(onStage)
  // Entry rides on the replacement record from its checkpoint: the receipt a sign-out clears cannot
  // be rebuilt from an address that holds nothing, and a session that dies after the checkpoint
  // must not lose it.
  if (entry) session.refundedEntry = entry
  const prior = refundedRecord ?? replacedRecord
  if (prior) {
    // The checkpoint closes the old record as replaced, and a deposit reaching its address later is
    // recovered off it. The old address spent the account's one-shot broadcast only if it recorded
    // one, or inherited that: a refund moves L1 funds and says nothing about it.
    session.replaced = {
      sipaAddress: prior.sipaAddress,
      refunded: refundedRecord !== undefined,
      broadcastSpent: prior.broadcast || prior.replaced?.broadcastSpent === true,
    }
  }
  // The address commits the fee, so a quote that only lowered the minimum re-derives the old
  // address: the session re-enters that record under the corrected quote instead of replacing it.
  const sameAddress = (sipaAddress: string) =>
    prior !== undefined && sipaAddress.toLowerCase() === prior.sipaAddress.toLowerCase()
  if (refundedRecord) {
    const derive = session.deriveRegistrationSipa
    session.deriveRegistrationSipa = async (args) => {
      const result = await derive(args)
      await deps.recovery.assertRefunded(refundedRecord)
      const reentry = sameAddress(result.sipaAddress)
      if (
        args.owner.toLowerCase() !== refundedRecord.account.toLowerCase() ||
        (reentry && (refundedRecord.fee === undefined || args.fee !== BigInt(refundedRecord.fee)))
      ) {
        throw new WalletError("registration.earnedSameAddress")
      }
      if (reentry) {
        // The refund emptied the address; entry stays on the record.
        if (entry && !refundedRecord.refundedEntry) {
          await deps.registrations.apply(refundedRecord.sipaAddress, {
            type: "refunded",
            txHash: entry.recoveryTxHash,
            entry,
          })
        }
        await deps.recovery.reopen(refundedRecord)
      }
      return result
    }
  }
  if (replacedRecord && !refundedRecord) {
    const derive = session.deriveRegistrationSipa
    session.deriveRegistrationSipa = async (args) => {
      const result = await derive(args)
      // A deposit landing at the old address during the quote fetch would be stranded once the
      // checkpoint overwrites its record. Re-check emptiness here, right before that write: a
      // funded old address aborts the replace and keeps its recoverable record instead.
      await deps.recovery.assertUnfunded(replacedRecord)
      return result
    }
  }
  let depositLink: LinkDeposit | undefined
  const accountService = session.accountService
  session.accountService = {
    signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
      // The session checks the name and account on L1 before requesting terms. Redeeming here
      // avoids spending a ticket on an account that already owns a name or on a taken name.
      ticketUnavailable =
        (await deps.redeemTicket(() => onStage?.("ticket_prove"))) === "unavailable"
      if (ticket) onStage?.("reserve")
      const claim = await accountService.signDomain(...args)
      if (requireEarnedQuote || refundedRecord) assertEarnedQuote(claim.terms, deps.asks)
      if (linkDeposit && (await linkCoversDeposit(linkDeposit, claim.terms, deps.withdrawalFee)))
        depositLink = linkDeposit
      return claim
    },
  }
  // The quote goes durable with the record, in the write that creates it.
  session.termsOf = (claim) =>
    checkpointRegistrationTerms(
      claim,
      { earnedExpected: requireEarnedQuote, ticket, depositLink },
      deps.reportShortAsk,
    )
  if (route) session.route = route
  const result = await startOxideRegistrationSession(session)
  switch (result.status) {
    case "taken":
      throw new NameTakenError(result.reason, handle)
    case "already_registered":
      throw result.name
        ? new WalletError("onboarding.alreadyClaimed", undefined, { data: { name: result.name } })
        : new WalletError("onboarding.alreadyClaimedOther")
    case "registered":
      return { kind: "custody", confirmed: true, oxideAccount: result.oxideAccount }
    // awaiting_deposit: the deposit address is derived + the claim is in hand; the sender must fund
    // it before the name registers. Presented as pending — the onboarding screen's deposit panel
    // shows the address + claim, and the detection task confirms once the relayer sweeps.
    case "awaiting_deposit": {
      // A manual sweep needs the claim cached, and this session's own broadcast may never cache it.
      if (prior) {
        await deps.nameClaims.put({
          address: prior.l2Address,
          handle,
          nameHash: prior.nameHash,
          signature: result.claim.signature,
          nonce: result.claim.nonce,
          deadline: result.claim.deadline,
          terms: result.claim.terms,
        })
      }
      // The sheet that shows the address owes its broadcast; the first attempt reuses this payload.
      if (result.broadcastOwed) deps.payloads.set(result.sipaAddress.toLowerCase(), result.payload)
      return {
        kind: "pending",
        oxideAccount: result.oxideAccount,
        claim: result.claim,
        ...(ticketUnavailable ? { ticketUnavailable: true as const } : {}),
        ...(depositLink ? { depositLink } : {}),
      }
    }
  }
}
