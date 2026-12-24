/**
 * A signup's claim on its tag: the checks a refunded or replaced record owes, the golden ticket a
 * paylink signup spends first, and the registration session whose checkpoint makes the quote
 * durable. The plaintext tag a recovered claim names is matched here too.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import type { Hex } from "viem"
import type { NameClaimResponse, RegistrationSchedule } from "@obsidion/core/types"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  accountServiceFor,
  activeWithdrawalFee,
  goldenTicketCoverage,
  matchWireNameHash,
  startOxideRegistrationSession,
  updateTicketSignup,
  type NameClaims,
  type NameTakenReason,
  type OnboardingKeys,
  type OxideRegistrationSessionDeps,
  type OxideRegistrationStage,
  type Page,
  type PendingRegistrationRecord,
  type RegistrationRecovery,
  type RegistrationRoute,
  type RegistrationStore,
  type RegistrationTerms,
  type Session,
  type TicketDevice,
  type TicketSignupStash,
} from "@obsidion/front-core/headless"
import { refundedEntry } from "../../registration/admission"
import { assertEarnedQuote } from "../../registration/earnedQuote"
import { linkDeposit as markerDeposit, type LinkDeposit } from "../../paylink/linkDeposit"
import {
  wireTermsFundLink,
  wireTermsFundTicket,
  type AskRules,
} from "../../registration/registrationAsk"
import { receivedClaimTerms } from "../registration/receivedClaims"
import { linkIdentity } from "../paylink/linkIdentity"
import type { RegistrationPayloads } from "../broadcasts/registrationExecutor"
import { resolveTagForCommit } from "../contacts/registryResolution"
import { redeemGoldenTicketForLink, type PreparedTicket } from "./goldenTicket"

export type ClaimStatus = "reserved" | "claimed"

/** The recovered on-chain claim, pending a plaintext tag to name it. */
export interface EnteredClaim {
  nameHash: string
  address: string
  ensDomain: string
}

export async function getClaimStatus(
  page: Parameters<typeof resolveTagForCommit>[0],
  handle: string,
): Promise<ClaimStatus> {
  const resolution = await resolveTagForCommit(page, handle)
  // Unclaimed names are reserved for whoever typed them; a claimed one (incl. a
  // stale-rollup record) routes to /enter, where the passkey proves ownership.
  return resolution.status === "notFound" ? "reserved" : "claimed"
}

/**
 * The tag cannot be claimed, one code per reason. The reason decides where the user goes next, so it
 * survives as far as the copy rather than collapsing into one failure.
 */
const NAME_TAKEN = {
  registered: "name.registered",
  reserved: "name.reserved",
  blocked: "name.blocked",
} as const satisfies Record<NameTakenReason, ErrorCode>

const TAKEN_CODES: ReadonlySet<ErrorCode> = new Set(Object.values(NAME_TAKEN))

/** Whether the name gate refused the tag. */
export function isNameTaken(err: unknown): err is WalletError {
  return err instanceof WalletError && TAKEN_CODES.has(err.code)
}

/** Whether a claim or refund spent the link, so its ticket can never redeem. */
export function isTicketLinkSpent(err: unknown): err is WalletError {
  return err instanceof WalletError && err.code === "registration.ticketLinkSpent"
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

/**
 * The link's note covers the ticket burn on the advertised ticket schedule and the executor's fee, with no prover tip:
 * registration does not need one, so gas never fails a link here. An unadvertised schedule prices
 * nothing, and nothing is spent on a guess.
 */
export function linkCoversTicketBurn(
  amount: bigint,
  advertised: RegistrationSchedule | undefined,
  withdrawalFee: bigint,
): boolean {
  if (!advertised) return false
  return goldenTicketCoverage(amount, advertised, 0n, withdrawalFee).covers
}

/** How a ticket-funded signup's redemption went before its claim was signed. */
export type TicketRedemption = "none" | "redeemed" | "unavailable"

/** The registration session's stages, plus a ticket signup's proof and the NameClaim after it. */
export type SignupStage = OxideRegistrationStage | "ticket_prove" | "reserve"

export const isRegistrationStage = (stage: SignupStage): stage is OxideRegistrationStage =>
  stage === "derive" || stage === "claim" || stage === "broadcast"

/**
 * A ticket-funded signup (the visitor chose to receive the link into a new account on a network
 * that issues tickets) redeems its golden ticket first, so the claim below quotes the ticket
 * schedule. Every refusal fails closed before the ticket is spent: a missing PXE, a note below the
 * threshold or one that cannot cover the registration burn all surface here, never as a paid quote
 * the link was meant to cover. A network that paused tickets is reported instead: the claim is
 * signed anyway, and the wizard keeps the ticket path only if a ticket redeemed earlier still
 * priced it. The ticket is the one the hosting wizard hands in: a marker another page left in the
 * tab never reaches this signup.
 */
export async function redeemLinkedGoldenTicket(
  session: TicketDevice &
    Pick<Session, "contractService"> & {
      page: Pick<Page, "platform" | "now"> & {
        chain: Parameters<typeof activeWithdrawalFee>[0]
        preparedTicket: PreparedTicket
      }
    },
  keys: OnboardingKeys,
  config: Parameters<typeof accountServiceFor>[0],
  wallet: ObsidionWallet | undefined,
  ticket: TicketSignupStash | null,
  onProving?: () => void,
): Promise<TicketRedemption> {
  if (!ticket) return "none"
  if (!wallet) throw new WalletError("wallet.notReady")
  const outcome = await redeemGoldenTicketForLink({
    wallet,

    contractService: await session.contractService.ready(),
    accountService: accountServiceFor(config, keys, session.page.now),
    secretKey: keys.secretKey,
    fragment: ticket.fragment,
    device: session,
    prepared: session.page.preparedTicket,
    covers: async (amount, advertised) =>
      linkCoversTicketBurn(amount, advertised, await activeWithdrawalFee(session.page.chain)),
    onProving,
  })
  if (outcome.amount !== undefined)
    updateTicketSignup(session.page.platform.storage.tabStash, {
      amount: outcome.amount.toString(),
    })
  switch (outcome.status) {
    case "unavailable":
      return "unavailable"
    case "below_threshold":
      throw new WalletError("registration.ticketBelowThreshold")
    case "cannot_cover":
      throw new WalletError("registration.ticketCannotCover")
  }
  return "redeemed"
}

/**
 * What a registration checkpoint makes durable beside its record: the quote, and the link whose
 * ticket the quote honours. A reopen finds the registration this link funds by that identity, and
 * never proves or claims again for it.
 */
export function checkpointRegistrationTerms(
  rules: AskRules,
  claim: NameClaimResponse,
  opts: {
    earnedExpected: boolean
    ticket: TicketSignupStash | null
    /** The link, when its note covers these terms' deposit (`linkCoversDeposit`). */
    depositLink?: LinkDeposit
  },
): RegistrationTerms {
  const ticket = opts.ticket && wireTermsFundTicket(claim.terms) ? opts.ticket : null
  return {
    ...receivedClaimTerms(rules, claim),
    ...(opts.earnedExpected ? { earnedExpected: true } : {}),
    ...(ticket
      ? {
          paylinkFunded: true,
          paylinkId: linkIdentity(ticket.fragment),
          ...(ticket.amount !== undefined ? { paylinkAmount: ticket.amount } : {}),
          ...(ticket.senderTag ? { paylinkSender: ticket.senderTag } : {}),
          ...(ticket.proverTip !== undefined ? { proverTip: ticket.proverTip } : {}),
          ...(ticket.speed !== undefined ? { speed: ticket.speed } : {}),
          ...(ticket.withdrawalFee !== undefined ? { withdrawalFee: ticket.withdrawalFee } : {}),
        }
      : opts.depositLink
      ? {
          paylinkFunded: true,
          paylinkId: linkIdentity(opts.depositLink.fragment),
          paylinkDeposit: true,
          ...(opts.depositLink.pastUser ? { paylinkPastUser: true } : {}),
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
  /** The build's registration asks. */
  rules: AskRules
  registrations: Pick<RegistrationStore, "apply">
  nameClaims: Pick<NameClaims, "put">
  recovery: Pick<RegistrationRecovery, "assertRefunded" | "assertUnfunded" | "reopen">
  /** Where the session's own payload waits for the address's first broadcast. */
  payloads: RegistrationPayloads
  /** The registration session's deps, built once any inbound invite is settled. */
  sessionDeps(
    onStage?: (stage: OxideRegistrationStage) => void,
  ): Promise<OxideRegistrationSessionDeps>
  /** Redeems the signup's ticket. Called only for a marker that carries one. */
  redeemTicket(onProving: () => void): Promise<TicketRedemption>
  withdrawalFee(): Promise<bigint>
}

export interface ClaimRequest {
  handle: string
  keys: Pick<OnboardingKeys, "account">
  onStage?: (stage: SignupStage) => void
  requireEarnedQuote?: boolean
  refundedRecord?: PendingRegistrationRecord
  replacedRecord?: PendingRegistrationRecord
  /** The signup link's marker: a ticket to redeem, or a paid link that pays the deposit. */
  ticket: TicketSignupStash | null
  /** A link that pays the deposit with no marker: the past-user check's. */
  linkDeposit?: LinkDeposit
  route?: RegistrationRoute
}

/**
 * Claims `handle`: a refunded or replaced record's checks, the ticket, then the registration
 * session, whose checkpoint closes the old record.
 */
export async function claimWith(deps: ClaimDeps, request: ClaimRequest): Promise<ClaimTagOutcome> {
  const { handle, keys, onStage, requireEarnedQuote = false, refundedRecord } = request
  const { replacedRecord, route } = request
  // A paid link redeems no ticket.
  const ticket = request.ticket?.paid ? null : request.ticket
  const linkDeposit = request.linkDeposit ?? markerDeposit(request.ticket)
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
    entry = refundedEntry(deps.rules, refundedRecord, refund)
  }
  const session = await deps.sessionDeps(onStage)
  // Entry rides on the replacement record from its checkpoint: the receipt a sign-out clears cannot
  // be rebuilt from an address that holds nothing, and a session that dies after the checkpoint
  // must not lose it.
  if (entry) session.refundedEntry = entry
  const prior = refundedRecord ?? replacedRecord
  if (prior) {
    // The checkpoint closes the old record as replaced, and a deposit reaching its address later is
    // recovered off it. The old address spent the account's broadcast rail only if it recorded
    // one, or inherited that: a refund moves L1 funds and says nothing about it. A retired address
    // spent another deployment's rail.
    session.replaced = {
      sipaAddress: prior.sipaAddress,
      refunded: refundedRecord !== undefined,
      broadcastSpent:
        prior.retiredAt === undefined &&
        (prior.broadcast || prior.replaced?.broadcastSpent === true),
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
      if (ticket) {
        ticketUnavailable =
          (await deps.redeemTicket(() => onStage?.("ticket_prove"))) === "unavailable"
        onStage?.("reserve")
      }
      const claim = await accountService.signDomain(...args)
      if (requireEarnedQuote || refundedRecord) assertEarnedQuote(deps.rules, claim.terms)
      if (linkDeposit && (await linkCoversDeposit(linkDeposit, claim.terms, deps.withdrawalFee)))
        depositLink = linkDeposit
      return claim
    },
  }
  // The quote goes durable with the record, in the write that creates it.
  session.termsOf = (claim) =>
    checkpointRegistrationTerms(deps.rules, claim, {
      earnedExpected: requireEarnedQuote,
      ticket,
      depositLink,
    })
  if (route) session.route = route
  const result = await startOxideRegistrationSession(session)
  switch (result.status) {
    case "taken":
      throw new WalletError(NAME_TAKEN[result.reason], undefined, { data: { handle } })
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

/** The bare form of `handle` that hashes to the entered claim's node; null when none does. */
export function tagMatches(entered: EnteredClaim, handle: string): string | null {
  return matchWireNameHash(handle, entered.ensDomain, entered.nameHash as Hex)
}

/** The bare form of `handle` that hashes to any of `nameHashes`; null when none does. */
export function reservedTagMatch(
  nameHashes: readonly Hex[],
  ensDomain: string,
  handle: string,
): string | null {
  for (const nameHash of nameHashes) {
    const matched = matchWireNameHash(handle, ensDomain, nameHash)
    if (matched) return matched
  }
  return null
}

export function confirmTag(
  entered: EnteredClaim,
  handle: string,
): { handle: string; address: string } {
  const matched = tagMatches(entered, handle)
  if (!matched) throw new WalletError("onboarding.tagMismatch", undefined, { data: { handle } })
  // The matched form is what re-hashes to the claim on every later detection tick.
  return { handle: matched, address: entered.address }
}
