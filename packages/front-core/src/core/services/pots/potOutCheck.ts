/**
 * What every signer checks before approving a burn of a pot that saves, and the executor before running
 * it. The escrow, its recipient, its recovery and the payload are rebuilt here from the profile, the
 * link and the member's own ticket; nothing the proposer wrote is trusted.
 */
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import {
  POT_SHARE_CAP,
  computePotMetaHash,
  payoutTicketFromWire,
  payoutTicketProblem,
  potOutLeg,
  potOutRecoverySalt,
  potOutSalt,
  skyEscrowArgsFromWire,
  type PotOutDestination,
  type PotOutLeg,
} from "@obsidion/sdk"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { getAddress, type Address, type Hex } from "viem"
import type { RegistryTagResolution } from "../RegistryTagResolver"

export interface PotOutCheckContext {
  potAddress: AztecAddress
  /** The link's escrow secret: it keys an outsider's deposit and recovery salts. */
  linkSecret: Fr
  chainId: Fr
  version: Fr
  /** The roster's pot keys, slot order. */
  signerPubkeys: (Point | string)[]
  /** The profile's Sky escrow factory. */
  factory: Address
  /** The Sky deployment's withdrawal executor. */
  l1Executor: EthAddress
  dai: EthAddress
  /** Fresh quotes, in DAI. An outsider payout may tip as if quoted up to {@link POT_QUOTE_DRIFT} times these. */
  quote: { escrowTip: bigint; releaseTip: bigint }
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
  /** Unix seconds. */
  now: bigint
}

/** How far fees may fall between proposing and approving: the proposer's quote may be this many times the approver's. */
export const POT_QUOTE_DRIFT = 2n

/** A refusal that proposing again at fresh fees fixes. */
export const POT_OUT_STALE = "the fee is out of date"

/** A burn this wallet's own check refuses. */
export class PotOutRefusedError extends Error {
  constructor(readonly problem: string) {
    super(`This payment can't be approved: ${problem}.`)
  }
}

const withMargin = (quoted: bigint) => (quoted * 11n + 9n) / 10n
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Why `out` must not be approved or run, or null. */
export async function checkPotOut(out: PotOutLeg, ctx: PotOutCheckContext): Promise<string | null> {
  const build = out.build
  if (!build) return "the payout names no destination"
  if (!same(build.factory, ctx.factory)) return "the payout uses another escrow factory"
  if (!out.l1Executor.equals(ctx.l1Executor)) return "the payout uses another executor"
  if (build.escrowArgs.route !== SkyRoute.Unstake) return "the payout does not unstake"
  if (out.amount <= 0n || out.amount > POT_SHARE_CAP) return "the payout is over the share cap"
  const nonce = build.escrowArgs.nonce as Hex

  let recipientCommitment: string
  if (build.kind === "member") {
    if (!build.member) return "the payout names no ticket"
    const { memberIndex } = build.member
    const pubkey = ctx.signerPubkeys[memberIndex]
    if (!pubkey) return "the payout names a slot outside the roster"
    // The member's ticket fixes its tips, and its minimum keeps fees under a tenth of the payout.
    const ticket = payoutTicketFromWire(build.member.ticket)
    if (ticket.validUntil <= ctx.now) return POT_OUT_STALE
    const problem = await payoutTicketProblem(ticket, {
      potAddress: ctx.potAddress,
      chainId: ctx.chainId,
      version: ctx.version,
      slot: memberIndex,
      pubkey,
      l1Executor: ctx.l1Executor,
      factory: ctx.factory,
      dai: ctx.dai,
      now: ctx.now,
    })
    if (problem) return problem
    const named = ticket.destination
    if (
      named.releaseTip !== BigInt(build.releaseTip) ||
      named.escrowArgs.relayerTip !== BigInt(build.escrowArgs.relayerTip) ||
      !same(named.escrowArgs.recoveryCommitment, build.escrowArgs.recoveryCommitment) ||
      !same(named.escrowArgs.nonce, nonce)
    ) {
      return "the payout differs from the member's ticket"
    }
    if (!ticket.userPayloadHash.equals(out.userPayloadHash)) {
      return "the payout differs from the member's ticket"
    }
    if (out.amount < ticket.minOut) return "the payout is under the member's minimum"
    recipientCommitment = named.escrowArgs.recipientCommitment
  } else {
    if (!build.outsider) return "the payout names no recipient"
    const tipCap = (quoted: bigint) => withMargin(quoted * POT_QUOTE_DRIFT)
    if (
      BigInt(build.escrowArgs.relayerTip) > tipCap(ctx.quote.escrowTip) ||
      BigInt(build.releaseTip) > tipCap(ctx.quote.releaseTip)
    ) {
      return POT_OUT_STALE
    }
    let resolution: RegistryTagResolution
    try {
      resolution = await ctx.resolveTag(build.outsider.recipientTag)
    } catch {
      return "the recipient's name cannot be read"
    }
    if (resolution.status !== "resolved") return "the recipient has no account"
    if (!same(resolution.l2Address, build.outsider.recipient)) {
      return "the recipient is not that name's account"
    }
    const account = EthAddress.fromString(resolution.account)
    if (account.isZero()) return "the recipient has no L1 account"
    const recovery = deriveRecoveryCommitment(potOutRecoverySalt(ctx.linkSecret, nonce), account)
    if (!same(recovery.toString(), build.escrowArgs.recoveryCommitment)) {
      return "the payout recovers to someone else"
    }
    recipientCommitment = (
      await computeRecipientCommitment(
        potOutSalt(ctx.linkSecret, nonce),
        AztecAddress.fromStringUnsafe(build.outsider.recipient),
      )
    ).toString()
  }

  const destination: PotOutDestination = {
    factory: getAddress(build.factory),
    escrowArgs: skyEscrowArgsFromWire({
      ...build.escrowArgs,
      recipientCommitment: recipientCommitment.toLowerCase(),
    }),
    releaseTip: BigInt(build.releaseTip),
  }
  let rebuilt: PotOutLeg
  try {
    rebuilt = potOutLeg(destination, {
      l1Executor: ctx.l1Executor,
      amount: out.amount,
      dai: ctx.dai,
    })
  } catch {
    return "the payout escrow is malformed"
  }
  if (!rebuilt.userPayloadHash.equals(out.userPayloadHash)) {
    return "the payout pays another escrow"
  }
  if (!computePotMetaHash(rebuilt.meta).equals(computePotMetaHash(out.meta))) {
    return "the payout's details differ"
  }
  return null
}

/** What the profile says a pot of this version holds. */
export interface PotVersionProfile {
  /** zk-DAI. */
  daiToken: string
  /** zk-sUSDS and its portal; absent where the profile lists no Sky deployment. */
  savings?: { token: string; portal: string }
}

export const POT_OTHER_VERSION = "Made with another version."

/**
 * Whether the pot's token and arrival portal are this profile's: a pot that saves holds the profile's
 * zk-sUSDS and takes arrivals from its sUSDS portal, which the token itself must name; a DAI pot holds
 * zk-DAI and names no portal. `readTokenPortal` reads the token's public `portal_address`.
 */
export async function potVersionProblem(
  pot: { token: string; arrivalPortal?: string },
  profile: PotVersionProfile,
  readTokenPortal: (token: string) => Promise<string>,
): Promise<string | null> {
  const portal = pot.arrivalPortal ?? EthAddress.ZERO.toString()
  if (EthAddress.fromString(portal).isZero()) {
    return same(pot.token, profile.daiToken) ? null : POT_OTHER_VERSION
  }
  if (!profile.savings) return POT_OTHER_VERSION
  if (!same(pot.token, profile.savings.token) || !same(portal, profile.savings.portal)) {
    return POT_OTHER_VERSION
  }
  const named = await readTokenPortal(pot.token)
  return same(named, portal) ? null : POT_OTHER_VERSION
}
