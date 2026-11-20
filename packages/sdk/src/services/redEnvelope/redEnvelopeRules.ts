/**
 * The red envelope's pure rules, mirrored from packages/contracts/doubler/contracts/red_envelope/src/main.nr: the
 * WeChat-style split, the randomness a drand signature gives each claim, and the canonical order a settle takes
 * claims in.
 */
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { targetRound } from "../doubler/doublerGame.js"
import type { RedEnvelopeConfig, RedEnvelopeParams } from "./types.js"

/** `BATCH`: the most claims one settle takes. */
export const SETTLE_BATCH = 4

/** `REFUND_GRACE`: seconds after the deadline before the rest can go back, so claims that landed in time settle. */
export const REFUND_GRACE = 600n

/** `MESSAGE_FIELDS` * 31: the longest message, in UTF-8 bytes. */
export const MAX_MESSAGE_BYTES = 93
const MESSAGE_FIELDS = 3
const FIELD_BYTES = 31

/** The `unit` of every envelope this wallet opens: one cent of the 18-decimal token. Every share is whole cents. */
export const SHARE_UNIT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

/** The most shares an envelope this wallet opens splits into, as WeChat's. Settles take four claims at a time. */
export const MAX_SHARES = 100

/** `CLAIM_SEPARATOR`: "RECL". */
const CLAIM_SEPARATOR = 0x5245434c

const U128 = (1n << 128n) - 1n

/**
 * One share, WeChat style, in units of `unit`: the last share takes what is left; any other is random between one
 * unit and twice the average left, and always leaves a unit for each share after it.
 */
export function splitShare(
  remaining: bigint,
  sharesLeft: number,
  unit: bigint,
  random: bigint,
): bigint {
  if (sharesLeft <= 0) return 0n
  if (sharesLeft === 1) return remaining
  const units = remaining / unit
  const left = BigInt(sharesLeft)
  const doubleAverage = (2n * units) / left
  const roomAfter = units - (left - 1n)
  const max = doubleAverage < roomAfter ? doubleAverage : roomAfter
  return (1n + (random % max)) * unit
}

/** `claim_random`: a claim's draw, the low 128 bits of a Poseidon2 hash of the signature's limbs and its marker. */
export async function claimRandom(
  sigX: readonly [bigint, bigint, bigint],
  sigY: readonly [bigint, bigint, bigint],
  recipient: AztecAddress,
): Promise<bigint> {
  const hash = await poseidon2Hash(
    [...sigX, ...sigY].map((limb) => new Fr(limb)).concat(recipient.toField()),
  )
  return hash.toBigInt() & U128
}

/** `claim_marker` siloed by the envelope: the nullifier a claim pushes, whose block a settle proves. */
export async function claimMarkerNullifier(
  envelope: AztecAddress,
  recipient: AztecAddress,
): Promise<Fr> {
  return siloNullifier(
    envelope,
    await poseidon2HashWithSeparator([recipient.toField()], CLAIM_SEPARATOR),
  )
}

/** A `Claim` note: a claim waiting for its settle. */
export interface WaitingClaim {
  /** The claimer's one-time claim address. */
  recipient: AztecAddress
  /** The block the claim was built on. */
  anchor: number
}

/** An `Opened` note: a settled claim. */
export interface SettledClaim {
  recipient: AztecAddress
  /** 0n when the claim came after the last share. */
  amount: bigint
  seq: number
}

/** Where a claim landed: the block whose nullifier range holds its marker, and that block's time. */
export interface ClaimBlock {
  block: number
  timestamp: bigint
}

/** A `Claim` note's packed fields, in the struct's order. */
export function claimNoteFields(items: readonly Fr[]): WaitingClaim {
  const [recipient, anchor] = items
  if (items.length !== 2 || !recipient || !anchor) {
    throw new WalletError("invariant", `a Claim note has ${items.length} fields, not 2`)
  }
  return { recipient: AztecAddress.fromFields([recipient]), anchor: Number(anchor.toBigInt()) }
}

/** An `Opened` note's packed fields, in the struct's order. */
export function openedNoteFields(items: readonly Fr[]): SettledClaim {
  const [recipient, amount, seq] = items
  if (items.length !== 3 || !recipient || !amount || !seq) {
    throw new WalletError("invariant", `an Opened note has ${items.length} fields, not 3`)
  }
  return {
    recipient: AztecAddress.fromFields([recipient]),
    amount: amount.toBigInt(),
    seq: Number(seq.toBigInt()),
  }
}

/**
 * The next settle's arguments: the first SETTLE_BATCH of `waiting` (in claim order) and the blocks holding them, padded
 * with zeros, and the round that splits them, the first at least settleDelay after the latest of those blocks.
 * Undefined with nothing waiting, or while any of those claims' blocks is not found.
 */
export function nextBatch(
  config: Pick<RedEnvelopeConfig, "drandGenesis" | "settleDelay">,
  waiting: readonly WaitingClaim[],
  found: readonly (ClaimBlock | undefined)[],
): { recipients: AztecAddress[]; blocks: number[]; round: bigint } | undefined {
  const batch = waiting.slice(0, SETTLE_BATCH)
  const landed = batch.map((_, i) => found[i])
  if (batch.length === 0 || landed.some((at) => at === undefined)) return undefined
  const latest = landed.reduce((max, at) => (at!.timestamp > max ? at!.timestamp : max), 0n)
  const pad = SETTLE_BATCH - batch.length
  return {
    recipients: [
      ...batch.map((c) => c.recipient),
      ...new Array<AztecAddress>(pad).fill(AztecAddress.ZERO),
    ],
    blocks: [...landed.map((at) => at!.block), ...new Array<number>(pad).fill(0)],
    round: targetRound(config, latest),
  }
}

/** The order a settle takes claims in: by the block each claim was built on, then by its claim address. */
export function claimOrder(
  a: { anchor: number; recipient: AztecAddress },
  b: { anchor: number; recipient: AztecAddress },
): number {
  if (a.anchor !== b.anchor) return a.anchor - b.anchor
  const x = a.recipient.toBigInt()
  const y = b.recipient.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}

/** Refuses terms `open` would revert, or a wallet would not open, before anything is signed. */
export function assertEnvelopeTerms({
  total,
  shares,
  message,
  ttlSeconds,
}: RedEnvelopeParams): void {
  const refuse = (why: string) => {
    throw new WalletError("redEnvelope.invalidTerms", why)
  }
  if (!Number.isInteger(shares) || shares < 1 || shares > MAX_SHARES) {
    refuse(`between 1 and ${MAX_SHARES} shares`)
  }
  if (total % SHARE_UNIT !== 0n) refuse("the total must be whole cents")
  if (total < SHARE_UNIT * BigInt(shares)) refuse("less than a cent a share")
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) refuse("the deadline must be in the future")
  encodeMessage(message)
}

/** The message as the `Greeting` note's fields: UTF-8, 31 bytes a field, zero padded. */
export function encodeMessage(message: string): Fr[] {
  const bytes = new TextEncoder().encode(message)
  if (bytes.length > MAX_MESSAGE_BYTES) {
    throw new WalletError(
      "redEnvelope.invalidTerms",
      `a message holds at most ${MAX_MESSAGE_BYTES} bytes`,
    )
  }
  return Array.from({ length: MESSAGE_FIELDS }, (_, i) => {
    const chunk = new Uint8Array(32)
    chunk.set(bytes.subarray(i * FIELD_BYTES, (i + 1) * FIELD_BYTES), 1)
    return Fr.fromBuffer(Buffer.from(chunk))
  })
}

/** The `Greeting` note's fields back into the message. */
export function decodeMessage(fields: readonly bigint[]): string {
  const bytes = fields.flatMap((field) => {
    const hex = field.toString(16).padStart(FIELD_BYTES * 2, "0")
    return Array.from({ length: FIELD_BYTES }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16))
  })
  let end = bytes.length
  while (end > 0 && bytes[end - 1] === 0) end--
  return new TextDecoder().decode(Uint8Array.from(bytes.slice(0, end)))
}
