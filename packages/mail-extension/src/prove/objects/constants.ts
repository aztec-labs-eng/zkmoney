/**
 * The objects lane's bounds, as `pdf_objects::steps`, `::blocks`, `::dict` and `::fold` state them.
 * `test/objects/plan.test.ts` holds each to the Noir source and `test/circuitArchive.test.ts` to the
 * compiled leaves' ABI.
 */

import type { InflateBounds } from "../inflate/witness"

export const BLOCK = 256
export const DEPTH = 10
export const BLOCKS_MAX = 1 << DEPTH
/** Bytes the `file` leaf hashes and absorbs: 640 blocks. */
export const FILE_MAX = 163840

export const PENDING_MAX = 8
/** One complete classic xref subsection, including the free object-zero entry. */
export const XREF_MAX = 256
/** High bit in a pending object number: read the dictionary as `/Resources`. */
export const PENDING_RESOURCE = 0x80000000
/** `pdf_text::font::MAX_FONTS`. */
export const FONTS_MAX = 24
/** Page-tree nodes one `visit` leaf reads. */
export const VISITS = 1
/** Objects one `draws` leaf reads. */
export const DRAWS = 4
export const STM_HEADER_MAX = 128

/** `inflate::header::MAX_CL_TOKENS`. */
const CL_TOKENS = 316

export const STM_BOUNDS: InflateBounds = {
  compressed: 2048,
  plaintext: 4096,
  tokens: 1024,
  blocks: 1,
  codeLengthTokens: CL_TOKENS,
}

export const CMAP_BOUNDS: InflateBounds = {
  compressed: 1024,
  plaintext: 1536,
  tokens: 512,
  blocks: 1,
  codeLengthTokens: CL_TOKENS,
}

export const CMAP_TOKENS = 384

/** `pdf_objects::dict`: entries of a captured array, a `/Font` map, `/Differences`, `/XObject` and `/Annots`. */
export const ARR_MAX = 4
export const FONTMAP_MAX = 4
export const DIFF_MAX = 8
export const XOBJMAP_MAX = 8
export const ANNOTS_MAX = 8

/** Dictionary windows the steps read, by what they read. */
export const WINDOW = {
  trailer: 256,
  catalog: 256,
  node: 512,
  font: 256,
  enc: 128,
  stream: 64,
  stmDict: 128,
  draw: 256,
} as const

/** Blocks per region, by field of `OpenRegions`, `VisitRegions`, `DrawRegions` and `FontRegions`. */
export const REGION_BLOCKS = {
  head: 2,
  tail: 2,
  xref: 22,
  trailer: 3,
  catalog: 3,
  stm: 10,
  node: 4,
  streamHead: 2,
  streamTail: 2,
  streamContent: 17,
  object: 3,
  font: 3,
  enc: 2,
  cmap: 6,
} as const

/** `fold::STATE_START`: the first `state_in` of every walk. */
export const STATE_START = 0n
export const STATE_TAG = 0x6f626a73n
/** `invoice_escrow::attachment::pages_fold`'s seed. */
export const PAGES_TAG = 0x7061676573n
export const BLOCK_TAG = 0x626c6bn
export const STM_TAG = 0x73746dn
/** `steps::FILE_SEED`: where the file's own sponge starts. */
export const FILE_SEED = 0x706466696c65n

/** `fold::DRAW_XOBJECT` and `fold::DRAW_ANNOT`. */
export const DRAW_XOBJECT = 0
export const DRAW_ANNOT = 1

/** The six keys the fold admits, in `pdf_objects::recursion` order. */
export const OBJECTS_STEP_CIRCUITS = [
  "objectsFile",
  "objectsOpen",
  "objectsVisit",
  "objectsDraws",
  "objectsFont",
  "objectsNode",
] as const

/** `fold::STEP_FIELDS`: what every leaf and node publishes. */
export const STEP_FIELDS = 3
