/**
 * `invoice_page::join` on this side: two adjacent runs of one page's leaves as one claim, the seam
 * checked under the node's own rules before a node proof pays for finding out, and the levels of
 * pairwise folding that bring a page set under the escrow's root budget.
 */

import { toField } from "../tree/field"
import type { InputMap, VerificationKey } from "../tree/port"
import { joinFailure, type PageLeafClaim, stateInputs } from "./witness"

/** One root the escrow verifies: a leaf's proof or a node's, with the claim it publishes. */
export interface PageRoot {
  claim: PageLeafClaim
  publicInputs: string[]
  proofFields: string[]
  isNode: boolean
}

/** Why `join` would refuse the pair, in the circuit's words, or null. */
export function foldFailure(left: PageLeafClaim, right: PageLeafClaim): string | null {
  if (left.windowLen === 0 || right.windowLen === 0) return "page leaf owns no byte"
  if (left.pageVkHash !== right.pageVkHash) return "page leaf key does not chain"
  if (left.nodeVkHash !== right.nodeVkHash) return "page node key does not chain"
  if (left.last) return "a page continues past its last leaf"
  return joinFailure(left, right)
}

/** `invoice_page::join`. Throws with the circuit's refusal where the seam does not hold. */
export function foldClaims(left: PageLeafClaim, right: PageLeafClaim): PageLeafClaim {
  const failure = foldFailure(left, right)
  if (failure) throw new Error(failure)
  return {
    pageIndex: left.pageIndex,
    leafIndex: left.leafIndex,
    windowOffset: left.windowOffset,
    windowLen: left.windowLen + right.windowLen,
    contentStateIn: left.contentStateIn,
    contentStateOut: right.contentStateOut,
    fontsCommit: left.fontsCommit,
    fontIn: left.fontIn,
    fontOut: right.fontOut,
    unmapped: left.unmapped + right.unmapped,
    candChainIn: left.candChainIn,
    candChainOut: right.candChainOut,
    candCount: left.candCount + right.candCount,
    maxMinor: left.maxMinor >= right.maxMinor ? left.maxMinor : right.maxMinor,
    dest: mergePackedDest(left.dest, right.dest),
    textOffsetIn: left.textOffsetIn,
    textOffsetOut: right.textOffsetOut,
    last: right.last,
    haloBack: left.haloBack,
    haloFwd: right.haloFwd,
    ownHead: left.ownHead,
    ownTail: right.ownTail,
    textHeadCommit: left.textHeadCommit,
    textFwdHaloCommit: right.textFwdHaloCommit,
    textTailCommit: right.textTailCommit,
    textBackHaloCommit: left.textBackHaloCommit,
    stateIn: left.stateIn,
    stateOut: right.stateOut,
    pageVkHash: left.pageVkHash,
    nodeVkHash: left.nodeVkHash,
    senderCommit: left.senderCommit !== 0n ? left.senderCommit : right.senderCommit,
    currencyMask: left.currencyMask | right.currencyMask,
  }
}

/** `invoice_destination::merge` over two packed states: a value once, a split where they differ. */
export function mergePackedDest(left: bigint[], right: bigint[]): bigint[] {
  const out = [...left]
  for (const at of [0, 2, 4]) {
    const l = left[at]!
    const r = right[at]!
    out[at] = l === 0n ? r : l
    out[at + 1] = left[at + 1]! | right[at + 1]! | (l !== 0n && r !== 0n && l !== r ? 1n : 0n)
  }
  return out
}

/** A claim as `abiEncode` takes `page_node`'s `left` and `right`. */
export function claimInputs(c: PageLeafClaim): InputMap {
  return {
    page_index: c.pageIndex,
    leaf_index: c.leafIndex,
    window_offset: c.windowOffset,
    window_len: c.windowLen,
    content_state_in: toField(c.contentStateIn),
    content_state_out: toField(c.contentStateOut),
    fonts_commit: toField(c.fontsCommit),
    font_in: c.fontIn,
    font_out: c.fontOut,
    unmapped: c.unmapped,
    cand_chain_in: toField(c.candChainIn),
    cand_chain_out: toField(c.candChainOut),
    cand_count: c.candCount,
    max_minor: toField(c.maxMinor),
    dest: {
      iban: toField(c.dest[0]!),
      iban_split: c.dest[1] !== 0n,
      sort: toField(c.dest[2]!),
      sort_split: c.dest[3] !== 0n,
      account: toField(c.dest[4]!),
      account_split: c.dest[5] !== 0n,
    },
    text_offset_in: c.textOffsetIn,
    text_offset_out: c.textOffsetOut,
    last: c.last,
    halo_back: c.haloBack,
    halo_fwd: c.haloFwd,
    own_head: c.ownHead,
    own_tail: c.ownTail,
    text_head_commit: toField(c.textHeadCommit),
    text_fwd_halo_commit: toField(c.textFwdHaloCommit),
    text_tail_commit: toField(c.textTailCommit),
    text_back_halo_commit: toField(c.textBackHaloCommit),
    state_in: stateInputs(c.stateIn),
    state_out: stateInputs(c.stateOut),
    page_vk_hash: toField(c.pageVkHash),
    node_vk_hash: toField(c.nodeVkHash),
    sender_commit: toField(c.senderCommit),
    currency_mask: c.currencyMask,
  }
}

/** `page_node::main`'s parameters over two roots. */
export function nodeInputs(
  left: PageRoot,
  right: PageRoot,
  pageVk: VerificationKey,
  nodeVk: VerificationKey,
): InputMap {
  return {
    left: claimInputs(left.claim),
    left_proof: left.proofFields,
    left_is_node: left.isNode,
    right: claimInputs(right.claim),
    right_proof: right.proofFields,
    right_is_node: right.isNode,
    page_vk: pageVk.fields,
    node_vk: nodeVk.fields,
  }
}

/** Roots left after `levels` pairwise folds of each page's `counts` leaves. */
export function rootsAfter(counts: readonly number[], levels: number): number {
  return counts.reduce((n, count) => n + Math.ceil(count / 2 ** levels), 0)
}

/**
 * The fewest fold levels that bring the page set to `budget` roots or under, or null when even one
 * root a page is over it.
 */
export function levelsToFit(counts: readonly number[], budget: number): number | null {
  if (counts.length > budget) return null
  let levels = 0
  while (rootsAfter(counts, levels) > budget) levels++
  return levels
}
