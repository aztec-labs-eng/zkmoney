/**
 * `pdf_objects::fold::State`, mirrored, and the transitions the steps make to it.
 *
 * Every leaf takes the state before it as a witness, so the leaves prove abreast only when this side
 * reaches the same states the circuits do. `stateCommit` is the Noir `commit` line for line; the
 * prover holds each leaf's published `state_out` to it.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { toField } from "../tree/field"
import { FONTS_MAX, PAGES_TAG, PENDING_MAX, STATE_TAG, XREF_MAX } from "./constants"

export interface ObjectsState {
  fileRoot: bigint
  fileLen: number
  /** The file absorbed as the body's base64 leaves absorb what they decode. */
  fileSponge: bigint
  /** Where every active object is: a file offset, or a member tagged `XREF_IN_OBJSTM`. */
  xrefOffsets: number[]
  /** The trailer's `/Root`, once the `xref` leaf has read it. */
  rootNum: number
  /** The object stream's own number, when the file has one. */
  stmNum: number
  stmCommit: bigint
  stmLen: number
  stmFirst: number
  fontsCommit: bigint
  tableFonts: number
  tableRows: number
  /** Top last; `PENDING_RESOURCE` tags a resource dictionary instead of a page-tree node. */
  pending: { num: number; res: boolean }[]
  pageCount: number
  pagesAcc: bigint
  /** Objects a page draws through that no `draws` step has read yet, as a hash stack. */
  drawsAcc: bigint
  drawsCount: number
  fonts: { name: bigint; num: number }[]
  fontsDone: number
  rowsEnd: number
}

export function emptyState(): ObjectsState {
  return {
    fileRoot: 0n,
    fileLen: 0,
    fileSponge: 0n,
    xrefOffsets: [],
    rootNum: 0,
    stmNum: 0,
    stmCommit: 0n,
    stmLen: 0,
    stmFirst: 0,
    fontsCommit: 0n,
    tableFonts: 0,
    tableRows: 0,
    pending: [],
    pageCount: 0,
    pagesAcc: PAGES_TAG,
    drawsAcc: 0n,
    drawsCount: 0,
    fonts: [],
    fontsDone: 0,
    rowsEnd: 0,
  }
}

export const cloneState = (s: ObjectsState): ObjectsState => ({
  ...s,
  xrefOffsets: [...s.xrefOffsets],
  pending: s.pending.map((p) => ({ ...p })),
  fonts: s.fonts.map((f) => ({ ...f })),
})

const pad = <T>(values: T[], size: number, fill: T): T[] => {
  if (values.length > size) throw new Error(`${values.length} entries exceed ${size}`)
  return [...values, ...new Array<T>(size - values.length).fill(fill)]
}

export function stateCommit(s: ObjectsState): bigint {
  const pending = pad(s.pending, PENDING_MAX, { num: 0, res: false })
  const fonts = pad(s.fonts, FONTS_MAX, { name: 0n, num: 0 })
  return poseidon2Hash([
    STATE_TAG,
    s.fileRoot,
    BigInt(s.fileLen),
    s.stmCommit,
    BigInt(s.stmLen),
    BigInt(s.stmFirst),
    s.fontsCommit,
    BigInt(s.tableFonts),
    BigInt(s.tableRows),
    BigInt(s.pending.length),
    BigInt(s.pageCount),
    s.pagesAcc,
    BigInt(s.fonts.length),
    BigInt(s.fontsDone),
    BigInt(s.rowsEnd),
    s.fileSponge,
    s.drawsAcc,
    BigInt(s.drawsCount),
    BigInt(s.rootNum),
    BigInt(s.stmNum),
    ...pending.map((p) => BigInt(p.num)),
    ...pending.map((p) => (p.res ? 1n : 0n)),
    ...fonts.map((f) => f.name),
    ...fonts.map((f) => BigInt(f.num)),
    ...pad(s.xrefOffsets, XREF_MAX, 0).map(BigInt),
  ])
}

/** The `State` parameter as `abiEncode` takes it. */
export function stateInputs(s: ObjectsState): Record<string, unknown> {
  const pending = pad(s.pending, PENDING_MAX, { num: 0, res: false })
  const fonts = pad(s.fonts, FONTS_MAX, { name: 0n, num: 0 })
  return {
    file_root: toField(s.fileRoot),
    file_len: s.fileLen,
    file_sponge: toField(s.fileSponge),
    xref_offsets: pad(s.xrefOffsets, XREF_MAX, 0),
    root_num: s.rootNum,
    stm_num: s.stmNum,
    stm_commit: toField(s.stmCommit),
    stm_len: s.stmLen,
    stm_first: s.stmFirst,
    fonts_commit: toField(s.fontsCommit),
    table_fonts: s.tableFonts,
    table_rows: s.tableRows,
    pending: pending.map((p) => p.num),
    pending_res: pending.map((p) => p.res),
    sp: s.pending.length,
    page_count: s.pageCount,
    pages_acc: toField(s.pagesAcc),
    draws_acc: toField(s.drawsAcc),
    draws_count: s.drawsCount,
    font_name: fonts.map((f) => toField(f.name)),
    font_num: fonts.map((f) => f.num),
    font_count: s.fonts.length,
    fonts_done: s.fontsDone,
    rows_end: s.rowsEnd,
  }
}

/** `fold::merge_fonts`: each name once, a name met twice naming the same object. */
export function mergeFonts(s: ObjectsState, map: readonly { name: bigint; num: number }[]): void {
  for (const entry of map) {
    const seen = s.fonts.find((f) => f.name === entry.name)
    if (seen && seen.num !== entry.num) throw new Error("one resource name names two fonts")
    if (seen) continue
    if (s.fonts.length >= FONTS_MAX) throw new Error(`more than ${FONTS_MAX} fonts`)
    s.fonts.push({ ...entry })
  }
}

/** `fold::push_draw`: one object a page draws through, onto the stack a `draws` step unwinds. */
export const pushDraw = (acc: bigint, num: number, kind: number): bigint =>
  poseidon2Hash([acc, BigInt(num), BigInt(kind)])

/** The compressed stream authenticated by an objects visit, in absolute file coordinates. */
export interface ObjectsStream {
  compressedCommit: bigint
  compressedOffset: number
  compressedLen: number
}

/** One page and its authenticated compressed stream, as the objects and escrow lanes fold it. */
export const foldPage = (
  acc: bigint,
  content: bigint,
  fonts: bigint,
  stream: ObjectsStream,
): bigint =>
  poseidon2Hash([
    acc,
    stream.compressedCommit,
    BigInt(stream.compressedOffset),
    BigInt(stream.compressedLen),
    content,
    fonts,
  ])

/** `pages_fold` over pages in order. */
export function pagesFold(
  contents: readonly bigint[],
  fonts: readonly bigint[],
  streams: readonly ObjectsStream[],
): bigint {
  if (contents.length !== fonts.length || contents.length !== streams.length)
    throw new Error("every page requires its font table and authenticated compressed stream")
  return contents.reduce(
    (acc, content, i) => foldPage(acc, content, fonts[i]!, streams[i]!),
    PAGES_TAG,
  )
}

/** A pack the bytes so far did not fill: `invoice_commit::Carry`. */
export interface Carry {
  value: bigint
  len: number
}

export const NO_CARRY: Carry = { value: 0n, len: 0 }

/**
 * `invoice_commit::file_absorb`: bytes joined to the open pack, a pack absorbed whenever it fills.
 * The carry is what makes the state a function of the bytes and not of where the body was cut.
 */
export function fileAbsorb(
  state: bigint,
  carry: Carry,
  bytes: Uint8Array,
  len: number,
): [bigint, Carry] {
  let s = state
  let acc = carry.value
  let held = carry.len
  for (let i = 0; i < len; i++) {
    acc = acc * 256n + BigInt(bytes[i] ?? 0)
    held += 1
    if (held === 31) {
      s = poseidon2Hash([s, acc, 31n])
      acc = 0n
      held = 0
    }
  }
  return [s, { value: acc, len: held }]
}

/** `invoice_commit::file_flush`: the state once the last partial pack is absorbed. */
export const fileFlush = (state: bigint, carry: Carry): bigint =>
  carry.len === 0 ? state : poseidon2Hash([state, carry.value, BigInt(carry.len)])

/** The whole file, as `steps::sponge` absorbs it. */
export function fileSponge(bytes: Uint8Array, seed: bigint): bigint {
  const [state, carry] = fileAbsorb(seed, NO_CARRY, bytes, bytes.length)
  return fileFlush(state, carry)
}
