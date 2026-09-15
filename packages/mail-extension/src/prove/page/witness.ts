/**
 * The page leaf's witness, its claim, and the seams the escrow holds between leaves.
 *
 * `planPageLeaves` turns a scanned page into everything each leaf publishes or is handed: the drawn
 * text laid into a body leaf's window with its halos, the candidate records the body leaf's own
 * sweep finds in it, the content sponge and candidate chain entering and leaving.
 * `pageLeafInputs` is that as `abiEncode` takes it; `claimFromPublicInputs` reads a proof back in
 * `attachment.nr`'s order; `joinFailure` is `join_attachment`'s seam rules, so a chain the escrow
 * would refuse is named before a proof pays for finding out.
 */

import { replay } from "../tree/candidates"
import { HALO_BACK, HALO_FWD } from "../tree/constants"
import { findSender, NO_SENDER, payeeDomainHash, type SenderPointer } from "../tree/sender"
import { fieldToBigInt, fieldToBool, fieldToU32, toField } from "../tree/field"
import { MASK_END } from "../tree/constants"

export { flattenReturn } from "../tree/field"
import { type CandidateRecord, couldStart, sweepWindow } from "../tree/sweep"
import {
  backHaloCommit,
  contentAbsorb,
  fwdHaloCommit,
  headCommit,
  tailCommit,
  zeroBackHalo,
  zeroFwdHalo,
} from "./commit"
import {
  CONTENT_SEED,
  LEAF_BACK,
  LEAF_FWD,
  MAX_FONTS,
  MAX_LEAF_CANDIDATES,
  MAX_LEAF_LABELS,
  MAX_LEAF_PROBES,
  PAGE_LEAF_FIELDS,
  SCAN_STATE_FIELDS,
  TEXT_WINDOW,
  WINDOW_BYTES,
} from "./constants"
import { type LeafScan, type PageScan, PageRefused, SCAN_START, type ScanState } from "./figures"
import { type FontTable, tableCommit, tableInputs } from "./font"

/** Inputs as `abiEncode` takes them. */
export type InputMap = Record<string, unknown>

export interface PageLeafWitness {
  pageIndex: number
  scan: LeafScan
  /** The leaf's text, between the neighbours' `HALO_BACK` and `HALO_FWD` bytes, zero off the page. */
  textWindow: Uint8Array
  textOffsetIn: number
  textOffsetOut: number
  /** What `sweep_window` finds in the leaf's own text, at page text offsets. */
  candidates: CandidateRecord[]
  /** The currency marks the leaf's own text draws on word boundaries, as `MASK_*` bits. */
  currencyMask: number
  contentStateIn: bigint
  contentStateOut: bigint
  candChainIn: bigint
  candChainOut: bigint
  /** Where `@domain` is drawn in the leaf's text window, or none. */
  sender: SenderPointer | null
}

/** `pageText[offset - HALO_BACK, offset + len + HALO_FWD)` in a `TEXT_WINDOW`, zero elsewhere. */
export function textWindow(pageText: Uint8Array, offset: number, len: number): Uint8Array {
  const window = new Uint8Array(TEXT_WINDOW)
  const end = HALO_BACK + len + HALO_FWD
  for (let i = 0; i < end; i++) {
    const at = offset - HALO_BACK + i
    if (at >= 0 && at < pageText.length) window[i] = pageText[at]!
  }
  return window
}

const isAlpha = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const lower = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)
const LABEL_HEADS = new Set([0x696261, 0x616363, 0x612f63, 0x736f72])

/** `invoice_destination::scan::could_label`: a payout label could start at window index `i`. */
function couldLabel(w: Uint8Array, i: number): boolean {
  const head = (lower(w[i] ?? 0) * 256 + lower(w[i + 1] ?? 0)) * 256 + lower(w[i + 2] ?? 0)
  return !isAlpha(w[i - 1] ?? 0) && LABEL_HEADS.has(head)
}

/**
 * The bounds a leaf's text has to sit under, or it has no witness: `MAX_LEAF_PROBES` figure starts,
 * `MAX_LEAF_CANDIDATES` figures and `MAX_LEAF_LABELS` label starts.
 */
function assertSweepFits(window: Uint8Array, len: number, leaf: number): void {
  const end = HALO_BACK + len
  let probes = 0
  let labels = 0
  for (let i = HALO_BACK; i < end; i++) {
    if (couldStart(window, i, end)) probes += 1
    if (couldLabel(window, i)) labels += 1
  }
  if (probes > MAX_LEAF_PROBES) {
    throw new PageRefused(
      `leaf ${leaf} has ${probes} currency-figure starts, over ${MAX_LEAF_PROBES}`,
    )
  }
  if (labels > MAX_LEAF_LABELS) {
    throw new PageRefused(`leaf ${leaf} has ${labels} payout label starts, over ${MAX_LEAF_LABELS}`)
  }
}

/**
 * Every leaf of a scanned page, chained from the seed and `candChainIn`. A leaf whose text draws
 * `@senderDomain` points at it, so the page's roots carry the payee field the escrow holds to the
 * signature.
 */
export function planPageLeaves(
  page: PageScan,
  pageIndex: number,
  candChainIn: bigint,
  senderDomain?: string,
): PageLeafWitness[] {
  let content = CONTENT_SEED
  let chain = candChainIn
  return page.leaves.map((scan) => {
    const len = scan.text.length
    const window = textWindow(page.text, scan.textOffset, len)
    assertSweepFits(window, len, scan.index)
    const { records: candidates, currencyMask } = sweepWindow(
      window,
      scan.textOffset,
      len,
      scan.index,
    )
    if (candidates.length > MAX_LEAF_CANDIDATES) {
      throw new PageRefused(
        `leaf ${scan.index} draws ${candidates.length} figures, over ${MAX_LEAF_CANDIDATES}`,
      )
    }
    const own = scan.window.subarray(LEAF_BACK, LEAF_BACK + WINDOW_BYTES)
    const leaf: PageLeafWitness = {
      pageIndex,
      scan,
      textWindow: window,
      textOffsetIn: scan.textOffset,
      textOffsetOut: scan.textOffset + len,
      candidates,
      currencyMask,
      contentStateIn: content,
      contentStateOut: contentAbsorb(content, own, scan.len),
      candChainIn: chain,
      candChainOut: replay(chain, candidates),
      sender: senderDomain ? findSender(window, HALO_BACK + len, senderDomain) : null,
    }
    content = leaf.contentStateOut
    chain = leaf.candChainOut
    return leaf
  })
}

/** `ScanState` as `abiEncode` takes it. */
export function stateInputs(s: ScanState): InputMap {
  return {
    mode: s.mode,
    ret: s.ret,
    lit_depth: s.litDepth,
    esc: s.esc,
    oct: s.oct,
    oct_n: s.octN,
    hex_hi: s.hexHi,
    hex_have: s.hexHave,
    dict_depth: s.dictDepth,
    num_neg: s.numNeg,
    num_int: s.numInt,
    num_dot: s.numDot,
    acc: toField(s.acc),
    acc_len: s.accLen,
    last_name: toField(s.lastName),
    last_tok: s.lastTok,
    shown: s.shown,
    hint: s.hint,
    drawing: s.drawing,
    sep: s.sep,
    code_hi: s.codeHi,
    code_have: s.codeHave,
    num_frac: s.numFrac,
    num_fdigits: s.numFdigits,
    ops: toField(s.ops),
    size_fx: s.sizeFx,
    scale_fx: s.scaleFx,
    line_x: toField(s.lineX),
    line_y: toField(s.lineY),
    pen_x: toField(s.penX),
    drawn_to: toField(s.drawnTo),
    drawn_y: toField(s.drawnY),
    run_width: toField(s.runWidth),
    run_nonempty: s.runNonempty,
  }
}

/** The two key hashes every page claim carries; see `invoice_page`. */
export interface PageKeyHashes {
  pageVkHash: bigint
  nodeVkHash: bigint
}

/** `page_figures::main`'s parameters for one leaf. */
export function pageLeafInputs(
  leaf: PageLeafWitness,
  table: FontTable,
  keys: PageKeyHashes,
): InputMap {
  const { scan } = leaf
  return {
    page_vk_hash: toField(keys.pageVkHash),
    node_vk_hash: toField(keys.nodeVkHash),
    page_index: leaf.pageIndex,
    leaf_index: scan.index,
    window_offset: scan.offset,
    window_len: scan.len,
    last: scan.last,
    content_state_in: toField(leaf.contentStateIn),
    cand_chain_in: toField(leaf.candChainIn),
    text_offset_in: leaf.textOffsetIn,
    state_in: stateInputs(scan.stateIn),
    font_in: scan.fontIn,
    table: tableInputs(table),
    witness: {
      window: Array.from(scan.window),
      text: Array.from(leaf.textWindow),
      text_len: scan.text.length,
      hints: {
        run_hints: Array.from(scan.runHints),
        font_hints: Array.from(scan.fontHints),
        glyph_hints: Array.from(scan.glyphHints),
      },
      sender_at: (leaf.sender ?? NO_SENDER).at,
      sender_len: (leaf.sender ?? NO_SENDER).len,
    },
  }
}

/** `invoice_page::PageClaim`, on this side of the ABI: one leaf's claim, or a node's over a run. */
export interface PageLeafClaim {
  pageIndex: number
  leafIndex: number
  windowOffset: number
  windowLen: number
  contentStateIn: bigint
  contentStateOut: bigint
  fontsCommit: bigint
  fontIn: number
  fontOut: number
  unmapped: number
  candChainIn: bigint
  candChainOut: bigint
  candCount: number
  maxMinor: bigint
  /** `invoice_destination::pack`, as published. */
  dest: bigint[]
  textOffsetIn: number
  textOffsetOut: number
  last: boolean
  haloBack: number
  haloFwd: [number, number]
  ownHead: [number, number]
  ownTail: number
  textHeadCommit: bigint
  textFwdHaloCommit: bigint
  textTailCommit: bigint
  textBackHaloCommit: bigint
  stateIn: ScanState
  stateOut: ScanState
  pageVkHash: bigint
  nodeVkHash: bigint
  /** `invoice_dkim::payee_field` over a domain drawn after an '@' in this run, or zero. */
  senderCommit: bigint
  /** `MASK_*` bits for every currency mark drawn on a word boundary in this run. */
  currencyMask: number
}

const fieldToU8 = (field: string): number => {
  const n = fieldToU32(field)
  if (n > 0xff) throw new Error(`public input is not a u8: ${field}`)
  return n
}

/** `attachment::unpack_state`: a `ScanState` in declaration order. */
function stateFromFields(f: readonly string[], at: number): ScanState {
  return {
    mode: fieldToU8(f[at]!),
    ret: fieldToU8(f[at + 1]!),
    litDepth: fieldToU32(f[at + 2]!),
    esc: fieldToU8(f[at + 3]!),
    oct: fieldToU32(f[at + 4]!),
    octN: fieldToU32(f[at + 5]!),
    hexHi: fieldToU32(f[at + 6]!),
    hexHave: fieldToBool(f[at + 7]!),
    dictDepth: fieldToU32(f[at + 8]!),
    numNeg: fieldToBool(f[at + 9]!),
    numInt: fieldToU32(f[at + 10]!),
    numDot: fieldToBool(f[at + 11]!),
    acc: fieldToBigInt(f[at + 12]!),
    accLen: fieldToU32(f[at + 13]!),
    lastName: fieldToBigInt(f[at + 14]!),
    lastTok: fieldToU8(f[at + 15]!),
    shown: fieldToU32(f[at + 16]!),
    hint: fieldToU8(f[at + 17]!),
    drawing: fieldToBool(f[at + 18]!),
    sep: fieldToBool(f[at + 19]!),
    codeHi: fieldToU32(f[at + 20]!),
    codeHave: fieldToBool(f[at + 21]!),
    numFrac: fieldToU32(f[at + 22]!),
    numFdigits: fieldToU32(f[at + 23]!),
    ops: fieldToBigInt(f[at + 24]!),
    sizeFx: fieldToU32(f[at + 25]!),
    scaleFx: fieldToU32(f[at + 26]!),
    lineX: fieldToBigInt(f[at + 27]!),
    lineY: fieldToBigInt(f[at + 28]!),
    penX: fieldToBigInt(f[at + 29]!),
    drawnTo: fieldToBigInt(f[at + 30]!),
    drawnY: fieldToBigInt(f[at + 31]!),
    runWidth: fieldToBigInt(f[at + 32]!),
    runNonempty: fieldToBool(f[at + 33]!),
  }
}

/** `invoice_page::KEYS_AT`: the two keys, the sender and the mask, after both states. */
const KEYS_AT = 33 + 2 * SCAN_STATE_FIELDS

/** `invoice_page::unpack`: a proof's public inputs read back as a claim. */
export function claimFromPublicInputs(f: readonly string[]): PageLeafClaim {
  if (f.length !== PAGE_LEAF_FIELDS) {
    throw new Error(`page leaf claim has ${f.length} public inputs, expected ${PAGE_LEAF_FIELDS}`)
  }
  return {
    pageIndex: fieldToU32(f[0]!),
    leafIndex: fieldToU32(f[1]!),
    windowOffset: fieldToU32(f[2]!),
    windowLen: fieldToU32(f[3]!),
    contentStateIn: fieldToBigInt(f[4]!),
    contentStateOut: fieldToBigInt(f[5]!),
    fontsCommit: fieldToBigInt(f[6]!),
    fontIn: fieldToU32(f[7]!),
    fontOut: fieldToU32(f[8]!),
    unmapped: fieldToU32(f[9]!),
    candChainIn: fieldToBigInt(f[10]!),
    candChainOut: fieldToBigInt(f[11]!),
    candCount: fieldToU32(f[12]!),
    maxMinor: fieldToBigInt(f[13]!),
    dest: f.slice(14, 20).map(fieldToBigInt),
    textOffsetIn: fieldToU32(f[20]!),
    textOffsetOut: fieldToU32(f[21]!),
    last: fieldToBool(f[22]!),
    haloBack: fieldToU8(f[23]!),
    haloFwd: [fieldToU8(f[24]!), fieldToU8(f[25]!)],
    ownHead: [fieldToU8(f[26]!), fieldToU8(f[27]!)],
    ownTail: fieldToU8(f[28]!),
    textHeadCommit: fieldToBigInt(f[29]!),
    textFwdHaloCommit: fieldToBigInt(f[30]!),
    textTailCommit: fieldToBigInt(f[31]!),
    textBackHaloCommit: fieldToBigInt(f[32]!),
    stateIn: stateFromFields(f, 33),
    stateOut: stateFromFields(f, 33 + SCAN_STATE_FIELDS),
    pageVkHash: fieldToBigInt(f[KEYS_AT]!),
    nodeVkHash: fieldToBigInt(f[KEYS_AT + 1]!),
    senderCommit: fieldToBigInt(f[KEYS_AT + 2]!),
    currencyMask: fieldToMask(f[KEYS_AT + 3]!),
  }
}

function fieldToMask(field: string): number {
  const mask = fieldToU8(field)
  if (mask >= MASK_END) throw new Error(`currency mask names no currency: ${field}`)
  return mask
}

/** What the circuit publishes for a leaf, short of `dest`, which only the circuit computes. */
export function expectedClaim(
  leaf: PageLeafWitness,
  table: FontTable,
  keys: PageKeyHashes,
): Omit<PageLeafClaim, "dest"> {
  const { scan } = leaf
  const own = scan.window.subarray(LEAF_BACK, LEAF_BACK + WINDOW_BYTES)
  const textLen = scan.text.length
  let max = 0n
  for (const c of leaf.candidates) if (c.minor > max) max = c.minor
  return {
    pageIndex: leaf.pageIndex,
    leafIndex: scan.index,
    windowOffset: scan.offset,
    windowLen: scan.len,
    contentStateIn: leaf.contentStateIn,
    contentStateOut: leaf.contentStateOut,
    fontsCommit: tableCommit(table),
    fontIn: scan.fontIn,
    fontOut: scan.fontOut,
    unmapped: scan.unmapped,
    candChainIn: leaf.candChainIn,
    candChainOut: leaf.candChainOut,
    candCount: leaf.candidates.length,
    maxMinor: max,
    textOffsetIn: leaf.textOffsetIn,
    textOffsetOut: leaf.textOffsetOut,
    last: scan.last,
    haloBack: scan.window[0]!,
    haloFwd: [scan.window[LEAF_BACK + WINDOW_BYTES]!, scan.window[LEAF_BACK + WINDOW_BYTES + 1]!],
    ownHead: [own[0]!, own[1]!],
    ownTail: own[WINDOW_BYTES - 1]!,
    textHeadCommit: headCommit(leaf.textWindow),
    textFwdHaloCommit: fwdHaloCommit(leaf.textWindow, textLen),
    textTailCommit: tailCommit(leaf.textWindow, textLen),
    textBackHaloCommit: backHaloCommit(leaf.textWindow),
    stateIn: scan.stateIn,
    stateOut: scan.stateOut,
    pageVkHash: keys.pageVkHash,
    nodeVkHash: keys.nodeVkHash,
    senderCommit: leaf.sender ? payeeDomainHash(senderDomainOf(leaf)) : 0n,
    currencyMask: leaf.currencyMask,
  }
}

/** The domain the pointer names, read back off the window the leaf was planned over. */
function senderDomainOf(leaf: PageLeafWitness): string {
  const { at, len } = leaf.sender!
  return String.fromCharCode(...leaf.textWindow.subarray(at + 1, at + 1 + len))
}

const STATE_KEYS = Object.keys(SCAN_START) as (keyof ScanState)[]

/** The fields of `ScanState` two states differ in. */
export function stateDiff(a: ScanState, b: ScanState): (keyof ScanState)[] {
  return STATE_KEYS.filter((k) => a[k] !== b[k])
}

/**
 * `join_attachment`'s rules over one seam, or for the page's first leaf over its start, as
 * `invoice_page` states them. A claim may be a node's over a run of leaves, so the leaf index only
 * has to rise across a seam; the windows are what must be adjacent. Returns the assertion text the
 * escrow would fail with, or null.
 */
export function joinFailure(prev: PageLeafClaim | null, leaf: PageLeafClaim): string | null {
  if (leaf.unmapped !== 0) return "a glyph the font table could not read"
  if (leaf.windowLen === 0) return "page leaf owns no byte"
  if (prev === null || prev.last) {
    if (leaf.leafIndex !== 0) return "a page does not start at its first leaf"
    if (leaf.windowOffset !== 0) return "a page does not start at its first byte"
    if (leaf.contentStateIn !== CONTENT_SEED) return "page content does not start at the seed"
    if (leaf.fontIn !== MAX_FONTS) return "a page does not start with no font selected"
    if (leaf.textOffsetIn !== 0) return "page text does not start at offset zero"
    if (leaf.haloBack !== 0) return "first leaf read a non-zero back halo"
    if (leaf.textBackHaloCommit !== zeroBackHalo())
      return "first leaf read a non-zero text back halo"
    const start = stateDiff(leaf.stateIn, SCAN_START).filter((k) => k !== "hint")
    if (start.length > 0) return `first leaf does not start in the start state: ${start.join(", ")}`
  } else {
    if (prev.fontsCommit !== leaf.fontsCommit) return "leaf read through another font table"
    if (leaf.pageIndex !== prev.pageIndex) return "leaf changes page mid-stream"
    if (leaf.leafIndex <= prev.leafIndex) return "page leaves are not in order"
    if (leaf.windowOffset !== prev.windowOffset + prev.windowLen)
      return "page windows are not adjacent"
    if (leaf.contentStateIn !== prev.contentStateOut) return "content sponge does not chain"
    if (leaf.fontIn !== prev.fontOut) return "selected font does not chain"
    if (leaf.textOffsetIn !== prev.textOffsetOut) return "text offset does not chain"
    if (leaf.haloBack !== prev.ownTail) return "leaf read a back halo that is not the previous tail"
    if (prev.haloFwd[0] !== leaf.ownHead[0] || prev.haloFwd[1] !== leaf.ownHead[1]) {
      return "previous leaf read a forward halo that is not this head"
    }
    if (prev.textFwdHaloCommit !== leaf.textHeadCommit)
      return "text forward halo is not the next head"
    if (prev.textTailCommit !== leaf.textBackHaloCommit)
      return "text back halo is not the previous tail"
    if (leaf.candChainIn !== prev.candChainOut) return "leaf candidate chain does not join"
    if (leaf.pageVkHash !== prev.pageVkHash) return "page leaf key does not chain"
    if (leaf.nodeVkHash !== prev.nodeVkHash) return "page node key does not chain"
    const chain = stateDiff(prev.stateOut, leaf.stateIn)
    if (chain.length > 0) return `scan state does not chain: ${chain.join(", ")}`
  }
  if (leaf.last) {
    if (leaf.haloFwd[0] !== 0 || leaf.haloFwd[1] !== 0)
      return "last leaf read a non-zero forward halo"
    if (leaf.textFwdHaloCommit !== zeroFwdHalo())
      return "last leaf read a non-zero text forward halo"
  }
  return null
}
