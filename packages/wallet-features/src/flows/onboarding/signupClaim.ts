/**
 * A signup's claim of its tag outside its screen: the speed a ticket signup's tap committed, the
 * ticket marker or the deposit a link pays, a past user's grant, the claim, and what its outcome
 * does to the link. The web's signup flow and the app's engine page run it over their own session.
 */
import { bestEffort } from "@obsidion/core/errors"
import {
  cacheConfirmedNameClaim,
  lapTimer,
  offerClaimLink,
  type OnboardingKeys,
  type PastUserClaimRequest,
  peekClaimStash,
  peekTicketSignup,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationRoute,
  type Session,
  type SignupStash,
  type TabStash,
  type TelemetryProps,
  valueOf,
  WalletError,
} from "@obsidion/front-core/headless"
import { linkDeposit, type LinkDeposit } from "../../paylink/linkDeposit"
import { VOUCHER_ANSWER_MS } from "../../paylink/linkVoucher"
import type { SpeedDecision } from "../../paylink/registrationSpeed"
import type { PastUserVerified } from "../../registration/pastUser"
import type { AskRules } from "../../registration/registrationAsk"
import { commitTicketSpeed } from "../paylink/ticketContinuation"
import { settleTicketClaim } from "../paylink/ticketSignup"
import type { claimTag, ClaimSession, SignInSession } from "./oxideOnboarding"
import { isRegistrationStage, type ClaimTagOutcome, type SignupStage } from "./tagClaim"

/** The session a signup claims in: a claim's, with its wallet, its link reads and its identity. */
export type SignupClaimSession = ClaimSession &
  Pick<SignInSession, "wallet" | "linkStatus" | "linkVouchers" | "namespace" | "identity"> & {
    page: Parameters<typeof cacheConfirmedNameClaim>[1]
  }

/** What the front hands a signup's claim: the build's asks, and a past user's grant. */
export interface SignupClaimFront {
  askRules: AskRules
  /** The grant a past user's verified proof earns for `tag`. */
  grantPastUser(verified: PastUserClaimRequest, tag: string): Promise<string>
}

export interface SignupClaimDeps {
  /** The session the claim starts in. */
  session: SignupClaimSession
  /** Hands the keys to the session, and returns the one the claim registers in. */
  handOff(keys: OnboardingKeys): SignupClaimSession
  front: SignupClaimFront
  pastUser: {
    state: ReadonlyStore<{ verified?: PastUserVerified }>
    setVerified(verified: PastUserVerified | undefined): void
  }
  signup: Pick<SignupStash, "grantToken" | "stashDrawnGrant">
  claimTag: typeof claimTag
  fireOnboarding(name: string, props?: TelemetryProps): void
  /** Each stage of the claim, and undefined as it starts; a replacement reports only the start. */
  onStage(stage?: SignupStage): void
  /** The claim named its account, before its outcome is applied. */
  onClaimed(account: string): void
}

export interface SignupClaimInput {
  keys: OnboardingKeys
  /** The tag the signup holds, read once the keys are handed off. */
  handle(): string
  route?: RegistrationRoute
  /** A refund's restart or an earned-price replacement, which claims the record's own tag. */
  replacing?: { refunded?: PendingRegistrationRecord; replaced?: PendingRegistrationRecord }
  /** Whether the claim requires an earned quote, read when the claim is asked for. */
  earned(): boolean
  /** A ticket signup: the speed its tap decided, and the record that tip goes to. */
  ticket?: { speed?: SpeedDecision; record(): PendingRegistrationRecord | null }
}

/**
 * What the paylink a past user's check handed out pays toward the deposit: its note's amount,
 * while the link is unclaimed, holds a voucher for the funding claim, and no other link waits in
 * the tab. Undefined otherwise, and the signup asks for a deposit as any other.
 */
async function pastUserLinkDeposit(
  session: Pick<Session, "linkStatus" | "linkVouchers"> & {
    page: { platform: { storage: { tabStash: TabStash } } }
  },
  fragment: string,
): Promise<LinkDeposit | undefined> {
  const waiting = peekClaimStash(session.page.platform.storage.tabStash)
  if (waiting !== null && waiting !== fragment) return undefined
  const read = (await bestEffort("paylink.statusUnread", session.linkStatus(fragment).read()))?.link
  if (read?.status !== "unclaimed" || read.baseUnits === undefined) return undefined
  const uses = await bestEffort(
    "paylink.voucherUnread",
    session.linkVouchers(fragment, read.tokenAddress, VOUCHER_ANSWER_MS).read(),
  )
  if (!uses) return undefined
  return {
    fragment,
    amount: read.baseUnits,
    proverTip: 0n,
    ...(read.senderTag ? { senderTag: read.senderTag } : {}),
    pastUser: true,
  }
}

/**
 * Claims the tag in the session the keys were handed to. Resolves to the outcome, and to whether
 * tickets paused for a ticket signup, whose link Home then claims as any other.
 */
export async function claimSignupTag(
  deps: SignupClaimDeps,
  input: SignupClaimInput,
): Promise<{ outcome: ClaimTagOutcome; paused: boolean }> {
  const { keys, route, replacing, ticket } = input
  const { page } = deps.session
  const { tabStash } = page.platform.storage
  const wallet = valueOf(deps.session.wallet)
  if (!wallet) throw new WalletError("wallet.notReady")
  if (ticket)
    await commitTicketSpeed(tabStash, deps.session.registrations, ticket.record(), ticket.speed)
  const ticketMarker = ticket ? peekTicketSignup(tabStash) : null
  const elapsed = lapTimer(page.now)
  const lap = lapTimer(page.now)
  deps.onStage()
  const session = deps.handOff(keys)
  const handle = input.handle()
  const tag = replacing?.refunded?.tag ?? replacing?.replaced?.tag ?? handle
  const verified = deps.pastUser.state.get().verified
  if (route === "past_user" && verified && !deps.signup.grantToken(tag)) {
    const token = await deps.front.grantPastUser(verified, tag)
    deps.pastUser.setVerified({ ...verified, tag, spent: true })
    deps.signup.stashDrawnGrant(tag, token)
  }
  // The check's link pays the deposit whatever tag the past user took.
  const pastUserLink = replacing || ticketMarker ? undefined : verified?.fragment
  const outcome = await deps.claimTag(
    deps.front.askRules,
    session,
    tag,
    keys,
    page.config,
    wallet,
    replacing
      ? undefined
      : (stage) => {
          deps.onStage(stage)
          if (isRegistrationStage(stage))
            deps.fireOnboarding("onboarding_oxide_stage", { stage, prev_stage_ms: lap() })
        },
    replacing ? true : input.earned(),
    replacing?.refunded,
    replacing?.replaced,
    replacing ? null : ticketMarker?.paid ? null : ticketMarker,
    replacing
      ? undefined
      : ticketMarker
      ? linkDeposit(ticketMarker)
      : pastUserLink
      ? await pastUserLinkDeposit(session, pastUserLink)
      : undefined,
    route,
  )
  // The link enters the tab once the registration names it: before that, the tab would read it
  // as a link the visitor opened.
  if (pastUserLink) offerClaimLink(tabStash, pastUserLink, true)
  // Confirmed on-chain only: a submitted op's is the detection tick's to report.
  if (outcome.kind === "custody" && !replacing) {
    deps.fireOnboarding("onboarding_tag_claimed", { duration_ms: elapsed() })
    // No detection tick runs for a record that closes here, so this caches the claim.
    cacheConfirmedNameClaim(session.nameClaims, session.page, {
      account: outcome.oxideAccount,
      tag: handle,
      l2Address: keys.account.getAddress().toString(),
    })
  }
  deps.onClaimed(outcome.oxideAccount)
  if (outcome.kind === "custody" || !ticket) return { outcome, paused: false }
  return { outcome, paused: await settleTicketClaim(session, outcome) }
}
