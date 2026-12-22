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
import type { LinkDeposit } from "../../paylink/linkDeposit"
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
  return resolution.status === "notFound" ? "reserved" : "claimed"
}

const NAME_TAKEN = {
  registered: "name.registered",
  reserved: "name.reserved",
  blocked: "name.blocked",
} as const satisfies Record<NameTakenReason, ErrorCode>

const TAKEN_CODES: ReadonlySet<ErrorCode> = new Set(Object.values(NAME_TAKEN))

export function isNameTaken(err: unknown): err is WalletError {
  return err instanceof WalletError && TAKEN_CODES.has(err.code)
}

export function isTicketLinkSpent(err: unknown): err is WalletError {
  return err instanceof WalletError && err.code === "registration.ticketLinkSpent"
}

export type ClaimTagOutcome =
  | { kind: "custody"; confirmed: true; oxideAccount: string }
  | {
      kind: "pending"
      oxideAccount: string
      claim: NameClaimResponse
      ticketUnavailable?: true
      depositLink?: LinkDeposit
    }

export function linkCoversTicketBurn(
  amount: bigint,
  advertised: RegistrationSchedule | undefined,
  withdrawalFee: bigint,
): boolean {
  if (!advertised) return false
  return goldenTicketCoverage(amount, advertised, 0n, withdrawalFee).covers
}

export type TicketRedemption = "none" | "redeemed" | "unavailable"

export type SignupStage = OxideRegistrationStage | "ticket_prove" | "reserve"

export const isRegistrationStage = (stage: SignupStage): stage is OxideRegistrationStage =>
  stage === "derive" || stage === "claim" || stage === "broadcast"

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

export function checkpointRegistrationTerms(
  rules: AskRules,
  claim: NameClaimResponse,
  opts: {
    earnedExpected: boolean
    ticket: TicketSignupStash | null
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

export interface ClaimDeps {
  rules: AskRules
  registrations: Pick<RegistrationStore, "apply">
  nameClaims: Pick<NameClaims, "put">
  recovery: Pick<RegistrationRecovery, "assertRefunded" | "assertUnfunded" | "reopen">
  payloads: RegistrationPayloads
  sessionDeps(
    onStage?: (stage: OxideRegistrationStage) => void,
  ): Promise<OxideRegistrationSessionDeps>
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
  ticket: TicketSignupStash | null
  linkDeposit?: LinkDeposit
  route?: RegistrationRoute
}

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
    entry = refundedEntry(deps.rules, refundedRecord, refund)
  }
  const session = await deps.sessionDeps(onStage)
  if (entry) session.refundedEntry = entry
  const prior = refundedRecord ?? replacedRecord
  if (prior) {
    session.replaced = {
      sipaAddress: prior.sipaAddress,
      refunded: refundedRecord !== undefined,
      broadcastSpent: prior.broadcast || prior.replaced?.broadcastSpent === true,
    }
  }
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
      await deps.recovery.assertUnfunded(replacedRecord)
      return result
    }
  }
  let depositLink: LinkDeposit | undefined
  const accountService = session.accountService
  session.accountService = {
    signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
      ticketUnavailable =
        (await deps.redeemTicket(() => onStage?.("ticket_prove"))) === "unavailable"
      if (ticket) onStage?.("reserve")
      const claim = await accountService.signDomain(...args)
      if (requireEarnedQuote || refundedRecord) assertEarnedQuote(deps.rules, claim.terms)
      if (linkDeposit && (await linkCoversDeposit(linkDeposit, claim.terms, deps.withdrawalFee)))
        depositLink = linkDeposit
      return claim
    },
  }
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
    case "awaiting_deposit": {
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

export function tagMatches(entered: EnteredClaim, handle: string): string | null {
  return matchWireNameHash(handle, entered.ensDomain, entered.nameHash as Hex)
}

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
  return { handle: matched, address: entered.address }
}
