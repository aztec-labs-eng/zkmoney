/**
 * The candidate list the escrow's `finalize` replays.
 *
 * `invoice_escrow::finalize` calls `replay(CAND_CHAIN_SEED, records, cand_count)` and requires the
 * result to equal the chain the leaves folded. So the list is not a summary of the body — it is the
 * exact set of records the leaves absorbed, and anything else fails to open. `sweep.ts` re-runs the
 * leaves' own scan to produce them; this assembles the body's chunks into one list, checks it opens
 * the chain before a transaction pays to find out, and flattens it the way `dkim_seam`'s sibling
 * layout expects.
 *
 * Slots past the count are five zeros. `unpack` reads every slot and refuses a label weight that is
 * not a `u8` or an emphasis flag that is not a bool, so padding has to be a valid record even though
 * `replay` and `pick` both ignore it.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { CAND_CHAIN_SEED, CAND_RECORD_FIELDS, MAX_CANDIDATES } from "./constants"
import { fieldToBool, fieldToU32, toField } from "./field"
import type { ChunkPlan, LeafPlan } from "./plan"
import { type CandidateRecord, seal, sweepWindow } from "./sweep"
import { leafWindow } from "./window"

export type { CandidateRecord } from "./sweep"

/** A list the escrow would refuse, named before a proof pays for finding out. */
export class CandidatesRefused extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "CandidatesRefused"
  }
}

/** `invoice_claim::candidate::absorb`, over one record. */
export function absorb(chain: bigint, record: CandidateRecord): bigint {
  return poseidon2Hash([
    chain,
    BigInt(record.offset),
    record.minor,
    BigInt(record.currency),
    BigInt(record.labelBiased),
    record.emph ? 1n : 0n,
  ])
}

/**
 * `invoice_claim::candidate::replay`.
 *
 * Offsets must strictly increase, which is what makes the chain a function of the SET rather than
 * of an ordering the prover picked, and what stops one figure being absorbed twice.
 */
export function replay(seed: bigint, records: readonly CandidateRecord[]): bigint {
  let chain = seed
  let previous = 0
  let seen = false
  for (const record of records) {
    if (seen && record.offset <= previous) {
      throw new CandidatesRefused("candidate offsets are not increasing")
    }
    previous = record.offset
    seen = true
    chain = absorb(chain, record)
  }
  return chain
}

export interface BodySweep {
  records: CandidateRecord[]
  /** The union of every swept chunk's mask: the currencies the body names. */
  currencyMask: number
}

/**
 * Every currency figure in the body, in the order the leaves absorbed them, and the currencies the
 * body names.
 *
 * A base64 chunk contributes nothing: that leaf proves its whole range is in the base64 alphabet,
 * which is what makes it sound for it to sweep nothing at all.
 */
export function bodySweep(body: Uint8Array, plan: LeafPlan): BodySweep {
  const records: CandidateRecord[] = []
  let currencyMask = 0
  for (const chunk of plan.chunks) {
    if (chunk.kind === "base64") continue
    const swept = sweepWindow(windowFor(body, chunk), chunk.start, chunk.len, chunk.index)
    records.push(...swept.records)
    currencyMask |= swept.currencyMask
  }
  if (records.length > MAX_CANDIDATES) {
    throw new CandidatesRefused(
      `body carries ${records.length} currency figures, over the escrow's ${MAX_CANDIDATES}`,
    )
  }
  return { records, currencyMask }
}

export const bodyCandidates = (body: Uint8Array, plan: LeafPlan): CandidateRecord[] =>
  bodySweep(body, plan).records

/** The window the leaf swept, which for a final chunk is the sealed one. */
function windowFor(body: Uint8Array, chunk: ChunkPlan): Uint8Array {
  const window = leafWindow(body, chunk)
  return chunk.kind === "final" ? seal(window, chunk.len) : window
}

/** `MAX_CANDIDATES` records of `CAND_RECORD_FIELDS`, in declaration order, zero-padded. */
export function flattenCandidates(records: readonly CandidateRecord[]): string[] {
  if (records.length > MAX_CANDIDATES) {
    throw new CandidatesRefused(`more than ${MAX_CANDIDATES} candidates`)
  }
  const flat = new Array<string>(MAX_CANDIDATES * CAND_RECORD_FIELDS).fill(toField(0))
  records.forEach((record, i) => {
    const at = i * CAND_RECORD_FIELDS
    flat[at] = toField(record.offset)
    flat[at + 1] = toField(record.minor)
    flat[at + 2] = toField(record.currency)
    flat[at + 3] = toField(record.labelBiased)
    flat[at + 4] = toField(record.emph ? 1 : 0)
  })
  return flat
}

/** `flattenCandidates` read back: the first `count` records of the escrow's flat list. */
export function unflattenCandidates(flat: readonly string[], count: number): CandidateRecord[] {
  if (flat.length !== MAX_CANDIDATES * CAND_RECORD_FIELDS) {
    throw new CandidatesRefused("the candidate list is not the escrow's width")
  }
  if (count > MAX_CANDIDATES) throw new CandidatesRefused(`more than ${MAX_CANDIDATES} candidates`)
  return Array.from({ length: count }, (_, i) => {
    const at = i * CAND_RECORD_FIELDS
    return {
      offset: fieldToU32(flat[at]!),
      minor: BigInt(flat[at + 1]!),
      currency: fieldToU32(flat[at + 2]!),
      labelBiased: fieldToU32(flat[at + 3]!),
      emph: fieldToBool(flat[at + 4]!),
    }
  })
}

/** What a page root publishes about its records: `invoice_escrow::pdf::PdfPage`'s chain fields. */
export interface PageChain {
  candChainIn: bigint
  candChainOut: bigint
  candCount: number
}

/**
 * `invoice_escrow::pdf::replay_candidates`: the flat list partitioned by each page root's count, each
 * partition replayed from that root's chain in and held to its chain out. Offsets restart on every
 * page, so the strict ordering is per page and the roots' order is the document's.
 */
export function pageCandidateList(
  pages: readonly PageChain[],
  flat: readonly string[],
): CandidateRecord[] {
  const count = pages.reduce((n, page) => n + page.candCount, 0)
  const records = unflattenCandidates(flat, count)
  let chain = CAND_CHAIN_SEED
  let cursor = 0
  for (const page of pages) {
    if (page.candChainIn !== chain) throw new CandidatesRefused("PDF candidate chain does not join")
    chain = replay(chain, records.slice(cursor, cursor + page.candCount))
    if (chain !== page.candChainOut) {
      throw new CandidatesRefused("candidate list does not open the PDF page's chain")
    }
    cursor += page.candCount
  }
  return records
}

export interface CandidateList {
  records: CandidateRecord[]
  /** The flat argument `deposit_with_invoice` takes. */
  fields: string[]
  /** What `replay` opens to. Equal to the last leaf's `cand_chain_out`, or the escrow refuses. */
  chain: bigint
}

/**
 * The list, checked against the chain the leaves published.
 *
 * `chainOut` is the whole-body claim's `cand_chain_out`. Checking here turns a body the escrow
 * could never accept into a named error rather than a reverted transaction after every leaf in it
 * has been proved.
 */
export function candidateList(
  body: Uint8Array,
  plan: LeafPlan,
  chainOut: string | bigint,
  count: number,
): CandidateList {
  const records = bodyCandidates(body, plan)
  if (records.length !== count) {
    throw new CandidatesRefused(
      `the leaves counted ${count} currency figures and this scan found ${records.length}`,
    )
  }
  const chain = replay(CAND_CHAIN_SEED, records)
  if (chain !== BigInt(chainOut)) {
    throw new CandidatesRefused("the candidate list does not open the leaves' chain")
  }
  return { records, fields: flattenCandidates(records), chain }
}
