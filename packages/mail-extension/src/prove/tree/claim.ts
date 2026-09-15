/**
 * `RangeClaim`, on this side of the ABI.
 *
 * `fromPublicInputs` reads a leaf's proof back into a claim; `toPublicInputs` writes it back in the
 * order the escrow hands to `verify_proof_with_type`. The two must stay inverse, because a field
 * read out of one position and written into another verifies a proof about different numbers and
 * nothing in the type system catches it. `assertRoundTrip` is what catches it.
 */

import {
  CLAIM_FIELDS,
  CURRENCY_START,
  DECODED_START,
  DEST_START,
  INFLATE_START,
  KIND_FINAL,
  MASK_END,
  REF_STATE_FIELDS,
  SENDER_START,
} from "./constants"
import { fieldToBool, fieldToU32, toField, ZERO_FIELD } from "./field"

export interface RangeClaim {
  firstIndex: number
  chunkCount: number
  startOffset: number
  byteLen: number
  shaStateIn: number[]
  shaStateOut: number[]
  /** `invoice_claim::KIND_*`. Which circuit proved the leaf, and for a join, its rightmost leaf. */
  kind: number
  bodyDigest: [string, string]
  headCommit: string
  fwdHaloCommit: string
  tailCommit: string
  backHaloCommit: string
  candChainIn: string
  candChainOut: string
  candCount: number
  maxMinor: string
  refStateIn: string[]
  refStateOut: string[]
  /** `invoice_destination::DestState`, packed. */
  dest: DestState
  /** DEFLATE bit cursor entering this range. */
  inflateBitIn: number
  /** The cursor after it. `fold` requires a left's out to be its right's in. */
  inflateBitOut: number
  /** Commitment over a window of this range's decoded base64 bytes, zero when it publishes none. */
  decodedCommit: string
  decodedOffset: number
  decodedLen: number
  /** `invoice_dkim::payee_field` over a domain this range found printed after an '@', or zero. */
  senderCommit: string
  /** `MASK_*` bits for every currency mark this range prints on a word boundary. Folds as a union. */
  currencyMask: number
}

/** Where a range says to pay, one slot per label that names a destination. */
export interface DestState {
  iban: string
  ibanSplit: boolean
  sort: string
  sortSplit: boolean
  account: string
  accountSplit: boolean
}

export function fromPublicInputs(fields: readonly string[]): RangeClaim {
  if (fields.length !== CLAIM_FIELDS) {
    throw new Error(`claim has ${fields.length} public inputs, expected ${CLAIM_FIELDS}`)
  }
  const refIn = fields.slice(31, 31 + REF_STATE_FIELDS)
  const refOut = fields.slice(31 + REF_STATE_FIELDS, 31 + 2 * REF_STATE_FIELDS)
  return {
    firstIndex: fieldToU32(fields[0]),
    chunkCount: fieldToU32(fields[1]),
    startOffset: fieldToU32(fields[2]),
    byteLen: fieldToU32(fields[3]),
    shaStateIn: fields.slice(4, 12).map(fieldToU32),
    shaStateOut: fields.slice(12, 20).map(fieldToU32),
    kind: fieldToU32(fields[20]),
    bodyDigest: [toField(fields[21]), toField(fields[22])],
    headCommit: toField(fields[23]),
    fwdHaloCommit: toField(fields[24]),
    tailCommit: toField(fields[25]),
    backHaloCommit: toField(fields[26]),
    candChainIn: toField(fields[27]),
    candChainOut: toField(fields[28]),
    candCount: fieldToU32(fields[29]),
    maxMinor: toField(fields[30]),
    refStateIn: refIn.map(toField),
    refStateOut: refOut.map(toField),
    dest: {
      iban: toField(fields[DEST_START]),
      ibanSplit: fieldToBool(fields[DEST_START + 1]),
      sort: toField(fields[DEST_START + 2]),
      sortSplit: fieldToBool(fields[DEST_START + 3]),
      account: toField(fields[DEST_START + 4]),
      accountSplit: fieldToBool(fields[DEST_START + 5]),
    },
    inflateBitIn: fieldToU32(fields[INFLATE_START]),
    inflateBitOut: fieldToU32(fields[INFLATE_START + 1]),
    decodedCommit: fields[DECODED_START]!,
    decodedOffset: fieldToU32(fields[DECODED_START + 1]),
    decodedLen: fieldToU32(fields[DECODED_START + 2]),
    senderCommit: toField(fields[SENDER_START]),
    currencyMask: fieldToMask(fields[CURRENCY_START]!),
  }
}

function fieldToMask(field: string): number {
  const mask = fieldToU32(field)
  if (mask >= MASK_END) throw new Error(`currency mask names no currency: ${field}`)
  return mask
}

/** `invoice_claim::serialize`, mirrored. The order the escrow verifies against. */
export function toPublicInputs(claim: RangeClaim): string[] {
  const out = new Array<string>(CLAIM_FIELDS).fill(toField(0))
  out[0] = toField(claim.firstIndex)
  out[1] = toField(claim.chunkCount)
  out[2] = toField(claim.startOffset)
  out[3] = toField(claim.byteLen)
  for (let i = 0; i < 8; i++) {
    out[4 + i] = toField(claim.shaStateIn[i])
    out[12 + i] = toField(claim.shaStateOut[i])
  }
  out[20] = toField(claim.kind)
  out[21] = claim.bodyDigest[0]
  out[22] = claim.bodyDigest[1]
  out[23] = claim.headCommit
  out[24] = claim.fwdHaloCommit
  out[25] = claim.tailCommit
  out[26] = claim.backHaloCommit
  out[27] = claim.candChainIn
  out[28] = claim.candChainOut
  out[29] = toField(claim.candCount)
  out[30] = claim.maxMinor
  for (let i = 0; i < REF_STATE_FIELDS; i++) {
    out[31 + i] = claim.refStateIn[i]
    out[31 + REF_STATE_FIELDS + i] = claim.refStateOut[i]
  }
  out[DEST_START] = claim.dest.iban
  out[DEST_START + 1] = toField(claim.dest.ibanSplit ? 1 : 0)
  out[DEST_START + 2] = claim.dest.sort
  out[DEST_START + 3] = toField(claim.dest.sortSplit ? 1 : 0)
  out[DEST_START + 4] = claim.dest.account
  out[DEST_START + 5] = toField(claim.dest.accountSplit ? 1 : 0)
  out[INFLATE_START] = toField(claim.inflateBitIn)
  out[INFLATE_START + 1] = toField(claim.inflateBitOut)
  out[DECODED_START] = claim.decodedCommit
  out[DECODED_START + 1] = toField(claim.decodedOffset)
  out[DECODED_START + 2] = toField(claim.decodedLen)
  out[SENDER_START] = claim.senderCommit
  out[CURRENCY_START] = toField(claim.currencyMask)
  return out
}

/** A claim read out of a proof and written back must be the same fields, in the same order. */
export function assertRoundTrip(fields: readonly string[]): RangeClaim {
  const claim = fromPublicInputs(fields)
  const back = toPublicInputs(claim)
  for (let i = 0; i < CLAIM_FIELDS; i++) {
    if (BigInt(back[i]) !== BigInt(fields[i])) {
      throw new Error(`claim field ${i} does not round-trip: ${fields[i]} -> ${back[i]}`)
    }
  }
  return claim
}

/**
 * `invoice_claim::fold`'s checks, run before the deposit is built.
 *
 * The circuit is the authority; this is only here so a doomed join costs a millisecond instead of a
 * transaction. Every message names the assertion it stands in for.
 */
export function foldFailure(left: RangeClaim, right: RangeClaim): string | null {
  if (left.chunkCount === 0) return "left covers no chunk"
  if (right.chunkCount === 0) return "right covers no chunk"
  if (right.firstIndex !== left.firstIndex + left.chunkCount)
    return "chunk indices are not adjacent"
  if (right.startOffset !== left.startOffset + left.byteLen) return "ranges are not adjacent"
  if (left.kind === KIND_FINAL) return "a left range cannot be the final one"
  if (!sameWords(left.shaStateOut, right.shaStateIn)) return "sha state does not chain"
  if (left.fwdHaloCommit !== right.headCommit) {
    return "left read a forward halo that is not right's prefix"
  }
  if (left.tailCommit !== right.backHaloCommit) {
    return "right read a back halo that is not left's suffix"
  }
  if (left.candChainOut !== right.candChainIn) return "candidate chain does not join"
  if (!sameFields(left.refStateOut, right.refStateIn))
    return "reference scanner state does not chain"
  if (left.inflateBitOut !== right.inflateBitIn) return "inflate bit cursor does not chain"
  if (!isZero(left.decodedCommit) && !isZero(right.decodedCommit)) {
    return "two ranges publish a decoded window"
  }
  return null
}

const sameWords = (a: number[], b: number[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

const sameFields = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => BigInt(x) === BigInt(b[i]))

/**
 * `invoice_claim::fold` over a whole invoice, on this side.
 *
 * The escrow is the authority; this exists so the extension can say what the leaves settled without
 * building a transaction, and so a set the escrow would reject is named here instead of reverting
 * on chain. Throws with the assertion the circuit would have failed on.
 */
export function foldClaims(claims: readonly RangeClaim[]): RangeClaim {
  if (claims.length === 0) throw new Error("an invoice has no leaf")
  return claims.reduce((left, right) => {
    const failure = foldFailure(left, right)
    if (failure !== null) throw new Error(failure)
    return {
      ...left,
      chunkCount: left.chunkCount + right.chunkCount,
      byteLen: left.byteLen + right.byteLen,
      shaStateOut: right.shaStateOut,
      kind: right.kind,
      bodyDigest: right.bodyDigest,
      fwdHaloCommit: right.fwdHaloCommit,
      tailCommit: right.tailCommit,
      candChainOut: right.candChainOut,
      candCount: left.candCount + right.candCount,
      maxMinor: BigInt(left.maxMinor) >= BigInt(right.maxMinor) ? left.maxMinor : right.maxMinor,
      refStateOut: right.refStateOut,
      dest: mergeDest(left.dest, right.dest),
      inflateBitOut: right.inflateBitOut,
      senderCommit: isZero(left.senderCommit ?? ZERO_FIELD)
        ? right.senderCommit ?? ZERO_FIELD
        : left.senderCommit,
      currencyMask: left.currencyMask | right.currencyMask,
      ...(isZero(left.decodedCommit)
        ? {
            decodedCommit: right.decodedCommit,
            decodedOffset: right.decodedOffset,
            decodedLen: right.decodedLen,
          }
        : {
            decodedCommit: left.decodedCommit,
            decodedOffset: left.decodedOffset,
            decodedLen: left.decodedLen,
          }),
    }
  })
}

/** `invoice_destination::merge`: one slot per label, and a disagreement is sticky. */
function mergeDest(left: DestState, right: DestState): DestState {
  const [iban, ibanSplit] = mergeSlot(left.iban, left.ibanSplit, right.iban, right.ibanSplit)
  const [sort, sortSplit] = mergeSlot(left.sort, left.sortSplit, right.sort, right.sortSplit)
  const [account, accountSplit] = mergeSlot(
    left.account,
    left.accountSplit,
    right.account,
    right.accountSplit,
  )
  return { iban, ibanSplit, sort, sortSplit, account, accountSplit }
}

function mergeSlot(a: string, aSplit: boolean, b: string, bSplit: boolean): [string, boolean] {
  const both = BigInt(a) !== 0n && BigInt(b) !== 0n
  return [BigInt(a) !== 0n ? a : b, aSplit || bSplit || (both && BigInt(a) !== BigInt(b))]
}

/** A field is zero however it was written: `0x0`, `0x00…0`, or `0`. */
const isZero = (field: string): boolean => BigInt(field) === 0n
