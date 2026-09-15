/**
 * `pdf_text` and `page_figures`'s numbers, mirrored.
 *
 * Every value here also exists under `packages/contracts/circuits/pdfText` or in
 * `invoiceTree/libs/escrow/src/attachment.nr`. The ones the ABI names are re-read out of the
 * compiled leaf by `assertPageArtifactAgrees` before any witness is built; the rest fail as an
 * assertion inside a proof, which is slower but still loud.
 */

import { HALO_BACK, HALO_FWD } from "../tree/constants"

/** `figures::WINDOW_BYTES`: content bytes one leaf owns. Whole 31-byte packs. */
export const WINDOW_BYTES = 961

/** `figures::LEAF_BACK` / `LEAF_FWD`: content bytes read around the window. */
export const LEAF_BACK = 1
export const LEAF_FWD = 2

/** The leaf's whole content window. */
export const LEAF_CONTENT_WINDOW = LEAF_BACK + WINDOW_BYTES + LEAF_FWD

/** `figures::SPACE_GAP`: how far from the last run a run must start to read as a word gap. */
export const SPACE_GAP = 200n

/** `figures::NUM_SCALE`, `NUM_INT_MAX`, `TEXT_UNIT`: the pen's units and bounds. */
export const NUM_SCALE = 1000
export const NUM_INT_MAX = 100_000
export const TEXT_UNIT = 1_000_000n

/** `figures::OPS` operands on the stack, each `OP_SLOT` wide in the packed field. */
export const OPS = 6
export const OP_SLOT = 1n << 33n

/** The BN254 scalar field, which the pen's positions are published in. */
export const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n

/** `page_figures::TEXT_BYTES`: drawn text one leaf may hold. */
export const TEXT_BYTES = WINDOW_BYTES

/** `page_figures::TEXT_WINDOW`: the drawn text with the body leaf's halos either side. */
export const TEXT_WINDOW = HALO_BACK + TEXT_BYTES + HALO_FWD

/** `page_figures::MAX_LEAF_CANDIDATES` / `MAX_LEAF_PROBES` / `MAX_LEAF_LABELS`. */
export const MAX_LEAF_CANDIDATES = 9
export const MAX_LEAF_PROBES = 24
export const MAX_LEAF_LABELS = 8

/** `figures::LeafHints` widths. */
export const MAX_LEAF_RUNS = Math.floor(WINDOW_BYTES / 2) + 1
export const MAX_LEAF_CODES = WINDOW_BYTES

/** `font::MAX_FONTS`, `MAX_GLYPH_ROWS`, `GLYPH_OUT_MAX`, `SPAN_MAX`. */
export const MAX_FONTS = 24
export const MAX_GLYPH_ROWS = 512
export const GLYPH_OUT_MAX = 3
export const SPAN_MAX = 65535

/** `font::NAME_MAX_LEN`: resource-name bytes that fix a font's identity, packed into one field. */
export const NAME_MAX_LEN = 31
/** `font::NAME_OVERLONG`: what a longer or empty name packs to, plus its length. */
export const NAME_OVERLONG = 1n << 248n
/** `font::DEFAULT_ADV`, `ADV_MAX`, `KEY_END`, `SLOT_NONE`. */
export const DEFAULT_ADV = 500
export const KEY_END = 0x100000000n
export const SLOT_NONE = 0xffffffff

/** `font::TABLE_TAG` ("fonts"), `invoice_commit::CONTENT_SEED` ("pdfcs"), `boundary::HALO_TAG`. */
export const TABLE_TAG = 0x666f6e7473n
export const CONTENT_SEED = 0x7064666373n
export const HALO_TAG = 0x686f6c61n

/** `invoice_commit::PACK_BYTES`: bytes per field in the content sponge and the halo commitments. */
export const PACK_BYTES = 31

/** `invoice_page::SCAN_STATE_FIELDS` and `PAGE_CLAIM_FIELDS`: a `ScanState` and a claim flat. */
export const SCAN_STATE_FIELDS = 34
export const PAGE_LEAF_FIELDS = 36 + 2 * SCAN_STATE_FIELDS

// Tokeniser modes, `scan::M_*`.
export const M_OUT = 0
export const M_ARR = 1
export const M_DICT = 2
export const M_LIT = 3
export const M_HEX = 4
export const M_NAME = 5
export const M_NUM = 6
export const M_OP = 7
export const M_IMG_ID = 8
export const M_IMG_EI = 9
export const M_SKIP_DICT = 10
export const M_SKIP_OUT = 11

// The last operand a run closed with, `scan::T_*`.
export const T_NONE = 0
export const T_STR = 1
export const T_ARR = 2
export const T_OTHER = 3

// Run hints, `scan::H_*`: which operator closes an operand run.
export const H_NONE = 0
export const H_TJ = 1
export const H_QUOTE = 2

/** `scan::OP_MAX_LEN` and the operators, packed big-endian. */
export const OP_MAX_LEN = 4
export const OP_TJ_LOWER = 0x546an
export const OP_TJ_UPPER = 0x544an
export const OP_TF = 0x5466n
export const OP_TD_LOWER = 0x5464n
export const OP_TD_UPPER = 0x5444n
export const OP_TM = 0x546dn
export const OP_TSTAR = 0x542an
export const OP_BT = 0x4254n
export const OP_BI = 0x4249n
export const OP_QUOTE = 0x27n
export const OP_DQUOTE = 0x22n
export const OP_OVERLONG = 0x100000000n

interface AbiShape {
  parameters: { name: string; type: unknown }[]
  return_type?: { abi_type: unknown } | null
}

function arrayLength(type: unknown): number | undefined {
  const t = type as { kind?: string; length?: number }
  return t?.kind === "array" ? t.length : undefined
}

function structField(type: unknown, name: string): unknown {
  const t = type as { kind?: string; fields?: { name: string; type: unknown }[] }
  if (t?.kind !== "struct") throw new Error("ABI node is not a struct")
  const found = t.fields?.find((f) => f.name === name)
  if (!found) throw new Error(`struct has no field ${name}`)
  return found.type
}

function flatWidth(type: unknown): number {
  const t = type as { kind?: string; length?: number; type?: unknown; fields?: { type: unknown }[] }
  switch (t?.kind) {
    case "field":
    case "integer":
    case "boolean":
      return 1
    case "array":
      return (t.length ?? 0) * flatWidth(t.type)
    case "struct":
      return (t.fields ?? []).reduce((sum, f) => sum + flatWidth(f.type), 0)
    default:
      throw new Error(`unsupported ABI kind ${String(t?.kind)}`)
  }
}

function want(label: string, actual: number | undefined, expected: number) {
  if (actual !== expected)
    throw new Error(`${label}: artifact says ${actual}, mirror says ${expected}`)
}

/** The mirrored widths against what the compiler emitted for `page_figures`. */
export function assertPageArtifactAgrees(abi: unknown): void {
  const { parameters, return_type } = abi as AbiShape
  const param = (name: string) => {
    const found = parameters.find((p) => p.name === name)
    if (!found) throw new Error(`page leaf ABI has no \`${name}\` parameter`)
    return found.type
  }
  const witness = param("witness")
  want("LEAF_CONTENT_WINDOW", arrayLength(structField(witness, "window")), LEAF_CONTENT_WINDOW)
  want("TEXT_WINDOW", arrayLength(structField(witness, "text")), TEXT_WINDOW)
  const hints = structField(witness, "hints")
  want("MAX_LEAF_RUNS", arrayLength(structField(hints, "run_hints")), MAX_LEAF_RUNS)
  want("MAX_LEAF_RUNS", arrayLength(structField(hints, "font_hints")), MAX_LEAF_RUNS)
  want("MAX_LEAF_CODES", arrayLength(structField(hints, "glyph_hints")), MAX_LEAF_CODES)
  const table = param("table")
  want("MAX_FONTS", arrayLength(structField(table, "fonts")), MAX_FONTS)
  want("MAX_GLYPH_ROWS", arrayLength(structField(table, "rows")), MAX_GLYPH_ROWS)
  want("SCAN_STATE_FIELDS", flatWidth(param("state_in")), SCAN_STATE_FIELDS)
  want("PAGE_LEAF_FIELDS", flatWidth(return_type?.abi_type), PAGE_LEAF_FIELDS)
}
