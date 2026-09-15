/** Bound-body public inputs and joins, mirrored from invoice_claim::bound. */
import { CAND_CHAIN_SEED, CLAIM_FIELDS } from "./constants"
import { assertRoundTrip, foldClaims, foldFailure, toPublicInputs, type RangeClaim } from "./claim"
import { fieldToU32, toField } from "./field"
import type { VerificationKey } from "./port"

export const BOUND_FIELDS = CLAIM_FIELDS + 24
export const MIME_TRANSPORT_PROFILE = 3
export const BOUND_CIRCUITS = ["leafBound", "leafFinalBound", "leafB64BoundV2", "bodyNode"] as const
export interface DecodeState {
  phase: number
  sextet: number
  padding: number
}
export interface FileCarry {
  value: string
  len: number
}
export interface BoundBodyClaim {
  range: RangeClaim
  payloadStart: number
  payloadEnd: number
  mimeBoundaryCommit: string
  decodeIn: DecodeState
  decodeOut: DecodeState
  stateIn: string
  carryIn: FileCarry
  countIn: number
  stateOut: string
  carryOut: FileCarry
  countOut: number
  keyHashes: string[]
  transportProfile: number
  mimeStateInCommit: string
  mimeStateOutCommit: string
}
export interface BoundBodyRoot {
  claim: BoundBodyClaim
  publicInputs: string[]
  proofFields: string[]
  isNode: boolean
}
export interface BoundBodyProof {
  root: BoundBodyRoot
  keys: VerificationKey[]
  leafCount: number
  nodeCount: number
}

export function boundFields(c: BoundBodyClaim): string[] {
  return [
    ...toPublicInputs(c.range),
    ...[
      c.payloadStart,
      c.payloadEnd,
      c.mimeBoundaryCommit,
      c.decodeIn.phase,
      c.decodeIn.sextet,
      c.decodeIn.padding,
      c.decodeOut.phase,
      c.decodeOut.sextet,
      c.decodeOut.padding,
      c.stateIn,
      c.carryIn.value,
      c.carryIn.len,
      c.countIn,
      c.stateOut,
      c.carryOut.value,
      c.carryOut.len,
      c.countOut,
      ...c.keyHashes,
      c.transportProfile,
      c.mimeStateInCommit,
      c.mimeStateOutCommit,
    ].map(toField),
  ]
}

export function readBoundClaim(fields: readonly string[]): BoundBodyClaim {
  if (fields.length !== BOUND_FIELDS)
    throw new Error(`bound body publishes ${fields.length} fields, expected ${BOUND_FIELDS}`)
  const tail = fields.slice(CLAIM_FIELDS)
  const uint = (i: number) => fieldToU32(tail[i]!)
  const decode = (i: number): DecodeState => {
    const state = { phase: uint(i), sextet: uint(i + 1), padding: uint(i + 2) }
    if (
      state.phase >= 4 ||
      state.sextet >= 64 ||
      state.padding > 2 ||
      (state.phase === 0 && state.sextet !== 0) ||
      (state.padding === 1 && (state.phase !== 3 || state.sextet !== 0)) ||
      (state.padding === 2 && (state.phase !== 0 || state.sextet !== 0))
    )
      throw new Error("invalid base64 decoder state")
    return state
  }
  const carry = (i: number): FileCarry => {
    const value = toField(tail[i]!)
    const len = uint(i + 1)
    if (len >= 31 || BigInt(value) >= 1n << BigInt(8 * len))
      throw new Error("invalid decoded file carry")
    return { value, len }
  }
  const c: BoundBodyClaim = {
    range: assertRoundTrip(fields.slice(0, CLAIM_FIELDS)),
    payloadStart: uint(0),
    payloadEnd: uint(1),
    mimeBoundaryCommit: toField(tail[2]!),
    decodeIn: decode(3),
    decodeOut: decode(6),
    stateIn: toField(tail[9]!),
    carryIn: carry(10),
    countIn: uint(12),
    stateOut: toField(tail[13]!),
    carryOut: carry(14),
    countOut: uint(16),
    keyHashes: tail.slice(17, 21).map(toField),
    transportProfile: uint(21),
    mimeStateInCommit: toField(tail[22]!),
    mimeStateOutCommit: toField(tail[23]!),
  }
  if (c.transportProfile !== MIME_TRANSPORT_PROFILE)
    throw new Error("bound body uses an unsupported MIME transport profile")
  assertTransportRange(c.range)
  if (!sameFields(boundFields(c), fields)) throw new Error("bound body claim does not round trip")
  return c
}

/** Version3 wrappers carry no economic or sender evidence; only the PDF page lane can supply it. */
export function assertTransportRange(range: RangeClaim): void {
  const none = (value: string) => BigInt(value) === 0n
  if (
    range.candCount !== 0 ||
    !none(range.maxMinor) ||
    BigInt(range.candChainIn) !== CAND_CHAIN_SEED ||
    BigInt(range.candChainOut) !== CAND_CHAIN_SEED ||
    !range.refStateIn.every(none) ||
    !range.refStateOut.every(none) ||
    !none(range.dest.iban) ||
    !none(range.dest.sort) ||
    !none(range.dest.account) ||
    range.dest.ibanSplit ||
    range.dest.sortSplit ||
    range.dest.accountSplit ||
    range.inflateBitIn !== 0 ||
    range.inflateBitOut !== 0 ||
    !none(range.senderCommit) ||
    !none(range.decodedCommit) ||
    range.decodedOffset !== 0 ||
    range.decodedLen !== 0 ||
    range.currencyMask !== 0
  )
    throw new Error("MIME transport publishes economic, sender or legacy decoded evidence")
}
export const sameFields = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => BigInt(v) === BigInt(b[i]!))
const sameDecode = (a: DecodeState, b: DecodeState) =>
  a.phase === b.phase && a.sextet === b.sextet && a.padding === b.padding

export function boundJoinFailure(left: BoundBodyClaim, right: BoundBodyClaim): string | null {
  const rangeFailure = foldFailure(left.range, right.range)
  if (rangeFailure) return rangeFailure
  if (left.payloadStart !== right.payloadStart || left.payloadEnd !== right.payloadEnd)
    return "attachment payload interval does not chain"
  if (BigInt(left.mimeBoundaryCommit) !== BigInt(right.mimeBoundaryCommit))
    return "MIME boundary does not chain"
  if (
    left.transportProfile !== MIME_TRANSPORT_PROFILE ||
    right.transportProfile !== MIME_TRANSPORT_PROFILE
  )
    return "MIME transport profile does not chain"
  if (BigInt(left.mimeStateOutCommit) !== BigInt(right.mimeStateInCommit))
    return "MIME parser state does not chain"
  if (!sameFields(left.keyHashes, right.keyHashes)) return "body verification keys do not chain"
  if (!sameDecode(left.decodeOut, right.decodeIn)) return "base64 decoder state does not chain"
  if (BigInt(left.stateOut) !== BigInt(right.stateIn)) return "decoded file state does not chain"
  if (
    left.carryOut.len !== right.carryIn.len ||
    BigInt(left.carryOut.value) !== BigInt(right.carryIn.value)
  )
    return "decoded file carry does not chain"
  if (left.countOut !== right.countIn) return "decoded file count does not chain"
  return null
}
export function foldBoundClaims(left: BoundBodyClaim, right: BoundBodyClaim): BoundBodyClaim {
  const refusal = boundJoinFailure(left, right)
  if (refusal) throw new Error(refusal)
  return {
    ...left,
    range: foldClaims([left.range, right.range]),
    decodeOut: right.decodeOut,
    stateOut: right.stateOut,
    carryOut: right.carryOut,
    countOut: right.countOut,
    mimeStateOutCommit: right.mimeStateOutCommit,
  }
}

/** ABI names over the already checked public statement; no financial value is added. */
export function boundInputs(c: BoundBodyClaim): Record<string, unknown> {
  const snake = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(snake)
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [
          key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
          snake(v),
        ]),
      )
    return value
  }
  return snake(c) as Record<string, unknown>
}
