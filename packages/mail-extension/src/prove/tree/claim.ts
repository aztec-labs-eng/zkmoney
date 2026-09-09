/**
 * `RangeClaim`, on this side of the ABI.
 *
 * A leaf and an aggregation node publish the same 50 public inputs in the same order, so a parent
 * cannot tell them apart and neither can this module. `fromPublicInputs` reads a child's proof back
 * into a claim; `toInputMap` hands it to the parent as a private struct parameter. The two must
 * stay inverse: the node passes `serialize(claim)` to `verify_proof_with_type`, so a field read out
 * of one position and written into another verifies a proof about different numbers, and nothing in
 * the type system catches it. `assertRoundTrip` is what catches it.
 */

import { CLAIM_FIELDS, DEST_START, INFLATE_START, REF_STATE_FIELDS } from "./constants"
import { fieldToBool, fieldToU32, toField } from "./field"

export interface RangeClaim {
  firstIndex: number
  chunkCount: number
  startOffset: number
  byteLen: number
  shaStateIn: number[]
  shaStateOut: number[]
  isFinal: boolean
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
  leafVkHash: string
  finalLeafVkHash: string
  nodeVkHash: string
  /** `invoice_destination::DestState`, packed. Appended after the fifty, so no index moved. */
  dest: DestState
  /** DEFLATE bit cursor entering this range. */
  inflateBitIn: number
  /** The cursor after it. `fold` requires a left's out to be its right's in. */
  inflateBitOut: number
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
    isFinal: fieldToBool(fields[20]),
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
    leafVkHash: toField(fields[47]),
    finalLeafVkHash: toField(fields[48]),
    nodeVkHash: toField(fields[49]),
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
  }
}

/** `invoice_claim::serialize`, mirrored. The order a parent verifies against. */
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
  out[20] = toField(claim.isFinal ? 1 : 0)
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
  out[47] = claim.leafVkHash
  out[48] = claim.finalLeafVkHash
  out[49] = claim.nodeVkHash
  out[DEST_START] = claim.dest.iban
  out[DEST_START + 1] = toField(claim.dest.ibanSplit ? 1 : 0)
  out[DEST_START + 2] = claim.dest.sort
  out[DEST_START + 3] = toField(claim.dest.sortSplit ? 1 : 0)
  out[DEST_START + 4] = claim.dest.account
  out[DEST_START + 5] = toField(claim.dest.accountSplit ? 1 : 0)
  out[INFLATE_START] = toField(claim.inflateBitIn)
  out[INFLATE_START + 1] = toField(claim.inflateBitOut)
  return out
}

/** The struct as `abiEncode` wants it: Noir's field names, integers as numbers, fields as hex. */
export function toInputMap(claim: RangeClaim): Record<string, unknown> {
  return {
    first_index: claim.firstIndex,
    chunk_count: claim.chunkCount,
    start_offset: claim.startOffset,
    byte_len: claim.byteLen,
    sha_state_in: claim.shaStateIn,
    sha_state_out: claim.shaStateOut,
    is_final: claim.isFinal,
    body_digest: claim.bodyDigest,
    head_commit: claim.headCommit,
    fwd_halo_commit: claim.fwdHaloCommit,
    tail_commit: claim.tailCommit,
    back_halo_commit: claim.backHaloCommit,
    cand_chain_in: claim.candChainIn,
    cand_chain_out: claim.candChainOut,
    cand_count: claim.candCount,
    max_minor: claim.maxMinor,
    ref_state_in: claim.refStateIn,
    ref_state_out: claim.refStateOut,
    leaf_vk_hash: claim.leafVkHash,
    final_leaf_vk_hash: claim.finalLeafVkHash,
    node_vk_hash: claim.nodeVkHash,
    dest: {
      iban: claim.dest.iban,
      iban_split: claim.dest.ibanSplit,
      sort: claim.dest.sort,
      sort_split: claim.dest.sortSplit,
      account: claim.dest.account,
      account_split: claim.dest.accountSplit,
    },
    inflate_bit_in: claim.inflateBitIn,
    inflate_bit_out: claim.inflateBitOut,
  }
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
 * `invoice_claim::fold`'s checks, run before the witness is built.
 *
 * The circuit is the authority; this is only here so a doomed fold costs a millisecond instead of a
 * proof. Every message names the assertion it stands in for.
 */
export function foldFailure(left: RangeClaim, right: RangeClaim): string | null {
  if (left.leafVkHash !== right.leafVkHash) return "children disagree on the leaf key"
  if (left.finalLeafVkHash !== right.finalLeafVkHash)
    return "children disagree on the final leaf key"
  if (left.nodeVkHash !== right.nodeVkHash) return "children disagree on the node key"
  if (left.chunkCount === 0) return "left covers no chunk"
  if (right.chunkCount === 0) return "right covers no chunk"
  if (right.firstIndex !== left.firstIndex + left.chunkCount)
    return "chunk indices are not adjacent"
  if (right.startOffset !== left.startOffset + left.byteLen) return "ranges are not adjacent"
  if (left.isFinal) return "a left child cannot be the final range"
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
  return null
}

const sameWords = (a: number[], b: number[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

const sameFields = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => BigInt(x) === BigInt(b[i]))
