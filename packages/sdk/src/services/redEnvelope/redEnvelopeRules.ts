/**
 * The red envelope's pure rules, mirrored from packages/contracts/doubler/contracts/red_envelope/src/main.nr: the
 * WeChat-style split, the randomness a drand signature gives each claim, and the canonical order a settle takes
 * claims in.
 */
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { WalletError } from "@obsidion/core/errors"

/** `BATCH`: the most claims one settle takes. */
export const SETTLE_BATCH = 4

/** `REFUND_GRACE`: seconds after the deadline before the rest can go back, so claims that landed in time settle. */
export const REFUND_GRACE = 600n

/** `MESSAGE_FIELDS` * 31: the longest message, in UTF-8 bytes. */
export const MAX_MESSAGE_BYTES = 93
const MESSAGE_FIELDS = 3
const FIELD_BYTES = 31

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
