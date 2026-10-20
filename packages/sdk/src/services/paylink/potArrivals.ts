/**
 * A pot that saves holds only zk-sUSDS. Money reaches it as sUSDS portal deposits to the pot under a
 * per-member arrival salt only link holders can compute, and leaves it as burns to an unstake
 * `SkyEscrow` whose run deposits DAI for the person paid. Mirrors split_link_note's arrival helpers;
 * the escrow and deposit pieces are oxide's own.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import {
  SkyRoute,
  encodeSkyEscrowDeploy,
  predictSkyEscrowAddressLocally,
  type SkyEscrowArgs,
} from "@oxide/experiments/sky/sky_savings.js"
import { getUserPayloadHash } from "@oxide/oxide-lib/content_hash.js"
import { computeDepositMessageHash } from "@oxide/oxide-lib/deposit_message_hashing.js"
import {
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { encodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import type { PortalContext } from "@oxide/oxide-lib/types.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { getAddress, type Address, type Hex } from "viem"
import type { PayoutTicketWire, SkyEscrowArgsWire } from "../../xmtp/types.js"
import { buildWithdrawMeta } from "../withdrawMeta.js"
import { MAX_SPLIT_MEMBERS } from "./processors/SplitPaylinkProcessor.js"
import { POT_SHARE_CAP, canonicalHash, verifyPayoutTicket, type PotOutLeg } from "./potSigning.js"

/** Arrivals one `credit` call takes; mirrors split_link_note's CREDIT_BATCH. */
export const POT_CREDIT_BATCH = 4

// Mirror split_link_note's separators.
const ARRIVAL_SALT_SEP = 4823n
const ARRIVAL_NULLIFIER_SEP = 4824n
const POT_SKY_NONCE_DOMAIN = "obsidion/pot-sky-nonce:1"
const POT_OUT_SALT_DOMAIN = "obsidion/pot-out-salt:1"
const POT_OUT_RECOVERY_DOMAIN = "obsidion/pot-out-recovery:1"

/** Member `memberIndex`'s deposit salt for the pot whose app nullifier hiding key is `nhkApp`. */
export function potArrivalSalt(nhkApp: Fr, memberIndex: number): Fr {
  return new Fr(poseidon2Hash([ARRIVAL_SALT_SEP, nhkApp.toBigInt(), BigInt(memberIndex)]))
}

/** The portal `recipientCommitment` every arrival for this member carries. Fixed per (pot, member). */
export function potArrivalCommitment(
  nhkApp: Fr,
  memberIndex: number,
  pot: AztecAddress,
): Promise<Fr> {
  return computeRecipientCommitment(potArrivalSalt(nhkApp, memberIndex), pot)
}

/** One portal deposit to the pot, told apart from the member's others by its inbox leaf. */
export interface PotArrival {
  memberIndex: number
  leafIndex: bigint
  /** Shares the portal deposited, net of its cut. */
  amount: bigint
}

/** The arrival's L1 -> L2 message, as `credit` recomputes it. */
export function potArrivalMessageHash(
  portal: PortalContext,
  args: { nhkApp: Fr; pot: AztecAddress; arrival: PotArrival },
): Promise<Fr> {
  return computeDepositMessageHash(portal, {
    sharedSecretSalt: potArrivalSalt(args.nhkApp, args.arrival.memberIndex),
    recipient: args.pot,
    amount: args.arrival.amount,
    messageLeafIndex: new Fr(args.arrival.leafIndex),
  })
}

/** Marks an arrival credited. Not siloed. */
export function potArrivalNullifier(messageHash: Fr, nhkApp: Fr): Fr {
  return new Fr(poseidon2Hash([ARRIVAL_NULLIFIER_SEP, messageHash.toBigInt(), nhkApp.toBigInt()]))
}

/**
 * The nonce of member `memberIndex`'s `k`th Sky escrow for this pot: L2 adds, L1 addresses and payout
 * tickets share the counter. Deterministic, so a restored wallet re-derives every escrow by scanning
 * `k`; its salts come from `deriveSkyEscrowSalts(masterSecret, nonce)`.
 */
export function potEscrowNonce(
  masterSecret: Fr,
  pot: AztecAddress,
  memberIndex: number,
  k: number,
): Hex {
  if (!Number.isSafeInteger(k) || k < 0) throw new Error("bad escrow counter")
  return canonicalHash(POT_SKY_NONCE_DOMAIN, [
    masterSecret.toString(),
    pot.toString(),
    String(memberIndex),
    String(k),
  ]).toString() as Hex
}

/** The deposit salt of a payment to someone outside the pot. Every link holder can compute it. */
export function potOutSalt(linkSecret: Fr, nonce: Hex): Fr {
  return canonicalHash(POT_OUT_SALT_DOMAIN, [linkSecret.toString(), nonce.toLowerCase()])
}

/** The recovery salt of that payment's escrow, which recovers to the recipient's own L1 account. */
export function potOutRecoverySalt(linkSecret: Fr, nonce: Hex): Fr {
  return canonicalHash(POT_OUT_RECOVERY_DOMAIN, [linkSecret.toString(), nonce.toLowerCase()])
}

/** Mirrors `cap_split_shares`: what one burn takes from a slot, and what stays. */
export function capSplitShares(amount: bigint): { paid: bigint; rest: bigint } {
  return amount > POT_SHARE_CAP
    ? { paid: POT_SHARE_CAP, rest: amount - POT_SHARE_CAP }
    : { paid: amount, rest: 0n }
}

/** Splits arrivals into `credit` calls. Arrivals a member's slot already holds are not repeated. */
export function planPotCreditBatches(
  arrivals: PotArrival[],
  batchSize = POT_CREDIT_BATCH,
): PotArrival[][] {
  if (batchSize < 1 || batchSize > POT_CREDIT_BATCH) throw new Error("bad credit batch size")
  const seen = new Set<string>()
  const unique = arrivals.filter((a) => {
    const key = a.leafIndex.toString()
    if (seen.has(key) || a.amount <= 0n) return false
    seen.add(key)
    return true
  })
  const batches: PotArrival[][] = []
  for (let i = 0; i < unique.length; i += batchSize) batches.push(unique.slice(i, i + batchSize))
  return batches
}

/** One `credit` call's fixed-width arrays; unused entries are all zero. */
export function padPotCredits(batch: PotArrival[]): {
  memberIndex: number[]
  leafIndex: Fr[]
  amount: bigint[]
} {
  if (batch.length === 0 || batch.length > POT_CREDIT_BATCH) throw new Error("bad credit batch")
  if (
    batch.some((a) => a.amount <= 0n || a.memberIndex < 0 || a.memberIndex >= MAX_SPLIT_MEMBERS)
  ) {
    throw new Error("malformed arrival")
  }
  const pad = <T>(values: T[], zero: T) => [
    ...values,
    ...Array.from({ length: POT_CREDIT_BATCH - values.length }, () => zero),
  ]
  return {
    memberIndex: pad(
      batch.map((a) => a.memberIndex),
      0,
    ),
    leafIndex: pad(
      batch.map((a) => new Fr(a.leafIndex)),
      Fr.ZERO,
    ),
    amount: pad(
      batch.map((a) => a.amount),
      0n,
    ),
  }
}

const DAI = 10n ** 18n
/** Fixed escrow tips for L1 deposit addresses, so an address can be reused while its tip still pays. */
export const POT_ESCROW_TIP_LADDER: readonly bigint[] = [
  DAI / 2n,
  DAI,
  2n * DAI,
  4n * DAI,
  8n * DAI,
  16n * DAI,
]

/** The smallest rung at or above `quoted` plus 10%, or undefined when the ladder tops out. */
export function potEscrowTipRung(quoted: bigint): bigint | undefined {
  const floor = (quoted * 11n + 9n) / 10n
  return POT_ESCROW_TIP_LADDER.find((rung) => rung >= floor)
}

/** Where a burn from the pot goes: an unstake Sky escrow and the release tip its burn offers. */
export interface PotOutDestination {
  factory: Address
  escrowArgs: SkyEscrowArgs
  releaseTip: bigint
}

/**
 * A Sky escrow's address and the run that executes it: `deployAndExecute`, which Main's relayer sends
 * once the escrow holds DAI. Anyone may send it; it pays its tip to the sender.
 */
export function skyEscrowRun(
  factory: Address,
  escrowArgs: SkyEscrowArgs,
  dai: EthAddress,
): { escrow: EthAddress; run: BroadcastL1Operation } {
  const escrow = EthAddress.fromString(predictSkyEscrowAddressLocally(factory, escrowArgs))
  const calldata = encodeSkyEscrowDeploy(escrowArgs)
  return {
    escrow,
    run: {
      target: EthAddress.fromString(factory),
      payoutToken: dai,
      calldata: Buffer.from(calldata.slice(2), "hex"),
      condition: L1OperationCondition.balance(dai, escrow),
    },
  }
}

/** The escrow a destination names, what its burn commits to, and the run that deposits its DAI. */
export function potOutEscrow(
  destination: PotOutDestination,
  dai: EthAddress,
): {
  escrow: EthAddress
  userPayload: Buffer
  userPayloadHash: Fr
  run: BroadcastL1Operation
} {
  if (destination.escrowArgs.route !== SkyRoute.Unstake) throw new Error("a payout unstakes")
  const { escrow, run } = skyEscrowRun(destination.factory, destination.escrowArgs, dai)
  const userPayload = encodePlainWithdrawalPayload({
    recipient: escrow,
    relayerTip: destination.releaseTip,
  })
  return { escrow, userPayload, userPayloadHash: getUserPayloadHash(userPayload), run }
}

/** The out leg a proposal signs for a burn of `amount` to `destination`. */
export function potOutLeg(
  destination: PotOutDestination,
  args: { l1Executor: EthAddress; amount: bigint; dai: EthAddress },
): PotOutLeg {
  const { escrow, userPayloadHash } = potOutEscrow(destination, args.dai)
  return {
    l1Executor: args.l1Executor,
    userPayloadHash,
    amount: args.amount,
    meta: buildWithdrawMeta({
      recipient: getAddress(escrow.toString()),
      sky: { ...destination.escrowArgs, factory: destination.factory },
    }),
  }
}

export function skyEscrowArgsToWire(args: SkyEscrowArgs): SkyEscrowArgsWire {
  return {
    route: args.route === SkyRoute.Unstake ? 1 : 0,
    recipientCommitment: args.recipientCommitment.toLowerCase(),
    recoveryCommitment: args.recoveryCommitment.toLowerCase(),
    relayerTip: args.relayerTip.toString(),
    nonce: args.nonce.toLowerCase(),
  }
}

export function skyEscrowArgsFromWire(w: SkyEscrowArgsWire): SkyEscrowArgs {
  return {
    route: w.route === 1 ? SkyRoute.Unstake : SkyRoute.Stake,
    recipientCommitment: w.recipientCommitment as Hex,
    recoveryCommitment: w.recoveryCommitment as Hex,
    relayerTip: BigInt(w.relayerTip),
    nonce: w.nonce as Hex,
  }
}

/** A decoded payout ticket. */
export interface PayoutTicket {
  l1Executor: EthAddress
  destination: PotOutDestination
  userPayloadHash: Fr
  minOut: bigint
  validUntil: bigint
  signature: string
}

export function payoutTicketFromWire(w: PayoutTicketWire): PayoutTicket {
  return {
    l1Executor: EthAddress.fromString(w.l1Executor),
    destination: {
      factory: getAddress(w.factory),
      escrowArgs: skyEscrowArgsFromWire(w.escrowArgs),
      releaseTip: BigInt(w.releaseTip),
    },
    userPayloadHash: Fr.fromString(w.userPayloadHash),
    minOut: BigInt(w.minOut),
    validUntil: BigInt(w.validUntil),
    signature: w.signature,
  }
}

export function payoutTicketToWire(t: PayoutTicket): PayoutTicketWire {
  return {
    l1Executor: t.l1Executor.toString().toLowerCase(),
    factory: t.destination.factory.toLowerCase(),
    escrowArgs: skyEscrowArgsToWire(t.destination.escrowArgs),
    releaseTip: t.destination.releaseTip.toString(),
    userPayloadHash: t.userPayloadHash.toString(),
    minOut: t.minOut.toString(),
    validUntil: Number(t.validUntil),
    signature: t.signature.toLowerCase(),
  }
}

/**
 * Why a ticket cannot pay slot `slot`, or null: a bad signature, an expired ticket, another executor
 * than the pot's, or an escrow and payload that do not match what it signed.
 */
export async function payoutTicketProblem(
  ticket: PayoutTicket,
  ctx: {
    potAddress: AztecAddress
    chainId: Fr
    version: Fr
    slot: number
    pubkey: Point | string
    /** The Sky deployment's withdrawal executor. */
    l1Executor: EthAddress
    factory: Address
    dai: EthAddress
    /** Unix seconds. */
    now: bigint
  },
): Promise<string | null> {
  if (ticket.validUntil <= ctx.now) return "ticket expired"
  if (!ticket.l1Executor.equals(ctx.l1Executor)) return "ticket names another executor"
  if (ticket.destination.factory.toLowerCase() !== ctx.factory.toLowerCase()) {
    return "ticket names another factory"
  }
  let payloadHash: Fr
  try {
    payloadHash = potOutEscrow(ticket.destination, ctx.dai).userPayloadHash
  } catch {
    return "ticket escrow is malformed"
  }
  if (!payloadHash.equals(ticket.userPayloadHash)) return "ticket escrow does not match its payload"
  const signed = await verifyPayoutTicket({
    potAddress: ctx.potAddress,
    chainId: ctx.chainId,
    version: ctx.version,
    slot: ctx.slot,
    l1Executor: ticket.l1Executor,
    userPayloadHash: ticket.userPayloadHash,
    minOut: ticket.minOut,
    validUntil: ticket.validUntil,
    pubkey: ctx.pubkey,
    signature: ticket.signature,
  })
  return signed ? null : "ticket signature does not verify"
}
