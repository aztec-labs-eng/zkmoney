/**
 * The objects lane's mirrors against the circuits: the same hashes over the same inputs (pinned in
 * `pdf_objects`'s `tests/fold.nr` too), every bound read off the Noir source, and the walk planned
 * over the demo PDF.
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { describe, expect, it } from "vitest"

import { INVOICE_LINES } from "../e2e/invoice"
import { pdfInvoice } from "../e2e/pdf"
import { BlockTree, blockHash } from "../../src/prove/objects/blocks"
import {
  ANNOTS_MAX,
  ARR_MAX,
  BLOCK,
  CMAP_BOUNDS,
  DIFF_MAX,
  DRAW_ANNOT,
  DRAWS,
  FILE_SEED,
  FONTMAP_MAX,
  XOBJMAP_MAX,
  XINDEX_MAX,
  XREF_IN_OBJSTM,
  XREF_MAX,
  XREF_ROW_MAX,
  XREF_SUBSECTIONS,
  XS_BOUNDS,
  XW_MAX,
  CMAP_TOKENS,
  DEPTH,
  FILE_MAX,
  FONTS_MAX,
  PAGES_TAG,
  PENDING_ANNOTS,
  PENDING_MAX,
  PENDING_RESOURCE,
  REGION_BLOCKS,
  STM_BOUNDS,
  STM_HEADER_MAX,
  VISITS,
  WINDOW,
} from "../../src/prove/objects/constants"
import { ObjectsRefused, planObjects } from "../../src/prove/objects/plan"
import { objectsNodes } from "../../src/prove/objects/prove"
import {
  emptyState,
  fileSponge,
  foldPage,
  pagesFold,
  pushDraw,
  stateCommit,
} from "../../src/prove/objects/state"
import { OBJECTS_CLAIM_FIELDS } from "../../src/prove/tree/witness"
import { pageStreamCommit } from "../../src/prove/inflate/claim"
import {
  ANNOTS_REF_BODIES,
  classicPdf,
  contentStream,
  formBodies,
  incompressible,
  incrementalPdf,
  manyFontsBodies,
  NESTED_FORM_BODIES,
  TEXT_FORM_BODIES,
  TEXT_FREE_FORM_BODIES,
  TWO_PAGE_BODIES,
  TYPE0_BODIES,
  xrefStreamPdf,
} from "./fixtures"

const CIRCUITS = fileURLToPath(new URL("../../../contracts/circuits/", import.meta.url))
const source = (path: string) => readFileSync(`${CIRCUITS}${path}`, "utf8")
const LIB = "pdfText/libs/objects/lib/src/"

function global(text: string, name: string): string {
  const found = text.match(new RegExp(`global ${name}: [^=]+= ([^;]+);`))
  if (!found) throw new Error(`${name} is not declared`)
  return found[1]!.trim()
}

const hex = (v: bigint) => `0x${v.toString(16)}`

describe("the objects mirrors", () => {
  it("hash a block, root a file and commit a state as the circuits do", () => {
    const ramp = new Uint8Array(BLOCK).map((_, i) => i % 251)
    expect(hex(blockHash(ramp, 0))).toBe(
      "0x2bf60c8262a0a9d397ed1cc9481bffe23296d1b98ab2239c00e8a32e5185d6fd",
    )
    expect(hex(new BlockTree(new Uint8Array([97, 98, 99])).root)).toBe(
      "0x1339824d0a3a9539157d3fd4ecf9ffae03e224e255b5e0fbc2d640c321948857",
    )
    expect(hex(stateCommit(emptyState()))).toBe(
      "0x15ca97be8c5e7a2f804a7565090b7bd4f805a3f0469b937a207b23cf90910d7e",
    )
    const s = emptyState()
    s.fileRoot = 5n
    s.fileLen = 3
    s.pending = [
      { num: 2, res: false },
      { num: 9, res: true },
    ]
    s.fonts = [{ name: 70n, num: 4 }]
    expect(hex(stateCommit(s))).toBe(
      "0x1c51e1cc7542accfc45bc02c9432290a89bb2338e0257f6289af09d6a669c15d",
    )
    const t = emptyState()
    t.rootNum = 1
    t.stmNum = 6
    t.xrefOffsets = [0, 9, XREF_IN_OBJSTM + 6 * 65536 + 1]
    expect(hex(stateCommit(t))).toBe(
      "0x19cbda5458d2f3d2fdfd638fef8dac5ddb359844b8ac7f7a1b278b6452f1c3f5",
    )
    expect(hex(fileSponge(new Uint8Array([97, 98, 99]), FILE_SEED))).toBe(
      "0x26f7cf0fc48eb26b7dad7fb07ff387e44969bb9f940b04ecd1cb9d0f2c063fb9",
    )
    expect(hex(pushDraw(0n, 9, DRAW_ANNOT))).toBe(
      "0xcb9a9a241dc426f9862e96a827bc4dbf694d23e4b628801b66c25a7b257ae21",
    )
    expect(
      hex(
        foldPage(PAGES_TAG, 1n, 2n, {
          compressedCommit: 3n,
          compressedOffset: 4,
          compressedLen: 5,
        }),
      ),
    ).toBe("0x24f959963cda6f2afd69800ea60fb378732fa21ec396451a89d6669dd8ede91e")
    expect(
      pagesFold([1n], [2n], [{ compressedCommit: 3n, compressedOffset: 4, compressedLen: 5 }]),
    ).toBe(
      foldPage(PAGES_TAG, 1n, 2n, { compressedCommit: 3n, compressedOffset: 4, compressedLen: 5 }),
    )
  })

  it("hand out regions whose paths climb to the root", () => {
    const file = new Uint8Array(3 * BLOCK + 17).map((_, i) => (i * 7) % 256)
    const tree = new BlockTree(file)
    const region = tree.region(2 * BLOCK + 5, 2)
    expect(region.first).toBe(2)
    region.blocks.forEach((row, j) => {
      let cur = blockHash(new Uint8Array(row), 0)
      region.paths[j]!.forEach((field, d) => {
        const sibling = BigInt(field)
        cur =
          ((region.first + j) >> d) & 1
            ? poseidon2Hash([sibling, cur])
            : poseidon2Hash([cur, sibling])
      })
      expect(cur).toBe(tree.root)
    })
  })

  it("hold every bound the circuits were written with", () => {
    const steps = source(`${LIB}steps.nr`)
    const blocks = source(`${LIB}blocks.nr`)
    const fold = source(`${LIB}fold.nr`)
    const escrow = source("invoiceTree/libs/escrow/src/attachment.nr")
    expect(Number(global(blocks, "BLOCK"))).toBe(BLOCK)
    expect(Number(global(blocks, "DEPTH"))).toBe(DEPTH)
    expect(Number(global(steps, "FILE_MAX"))).toBe(FILE_MAX)
    expect(Number(global(steps, "VISITS"))).toBe(VISITS)
    expect(Number(global(steps, "DRAWS"))).toBe(DRAWS)
    const commit = source("libs/commit/src/lib.nr")
    expect(BigInt(global(commit, "FILE_SEED").split("//")[0]!.trim())).toBe(FILE_SEED)
    expect(Number(global(steps, "STM_HEADER_MAX"))).toBe(STM_HEADER_MAX)
    expect(Number(global(steps, "CMAP_TOKENS"))).toBe(CMAP_TOKENS)
    expect(Number(global(fold, "PENDING_MAX"))).toBe(PENDING_MAX)
    expect(Number(global(fold, "PENDING_RESOURCE"))).toBe(PENDING_RESOURCE)
    expect(Number(global(fold, "PENDING_ANNOTS"))).toBe(PENDING_ANNOTS)
    const xref = source(`${LIB}xref.nr`)
    expect(Number(global(xref, "XREF_MAX"))).toBe(XREF_MAX)
    expect(Number(global(xref, "SUBSECTIONS"))).toBe(XREF_SUBSECTIONS)
    expect(Number(global(xref, "IN_OBJSTM"))).toBe(XREF_IN_OBJSTM)
    expect(Number(global(xref, "ROW_MAX"))).toBe(XREF_ROW_MAX)
    const dict = source(`${LIB}dict.nr`)
    expect(Number(global(dict, "XW_MAX"))).toBe(XW_MAX)
    expect(Number(global(dict, "XINDEX_MAX"))).toBe(XINDEX_MAX)
    expect(Number(global(dict, "ARR_MAX"))).toBe(ARR_MAX)
    expect(Number(global(dict, "FONTMAP_MAX"))).toBe(FONTMAP_MAX)
    expect(Number(global(dict, "DIFF_MAX"))).toBe(DIFF_MAX)
    expect(Number(global(dict, "XOBJMAP_MAX"))).toBe(XOBJMAP_MAX)
    expect(Number(global(dict, "ANNOTS_MAX"))).toBe(ANNOTS_MAX)
    expect(Number(global(source("pdfText/libs/text/src/font.nr"), "MAX_FONTS"))).toBe(FONTS_MAX)
    const bounds = (prefix: string) => ({
      compressed: Number(global(steps, `${prefix}_C`)),
      plaintext: Number(global(steps, `${prefix}_P`)),
      tokens: Number(global(steps, `${prefix}_T`)),
      blocks: Number(global(steps, `${prefix}_B`)),
    })
    expect({ ...bounds("STM"), codeLengthTokens: STM_BOUNDS.codeLengthTokens }).toEqual(STM_BOUNDS)
    expect({ ...bounds("CMAP"), codeLengthTokens: CMAP_BOUNDS.codeLengthTokens }).toEqual(
      CMAP_BOUNDS,
    )
    expect({ ...bounds("XS"), codeLengthTokens: XS_BOUNDS.codeLengthTokens }).toEqual(XS_BOUNDS)
    const windows: [keyof typeof WINDOW, string][] = [
      ["trailer", "TRAILER_W"],
      ["catalog", "CATALOG_W"],
      ["node", "NODE_W"],
      ["font", "FONT_W"],
      ["enc", "ENC_W"],
      ["stream", "STREAM_W"],
      ["stmDict", "STM_DICT_W"],
      ["draw", "DRAW_W"],
      ["form", "FORM_W"],
    ]
    for (const [key, name] of windows) expect(Number(global(steps, name)), name).toBe(WINDOW[key])
    const regions: [keyof typeof REGION_BLOCKS, string][] = [
      ["head", "head"],
      ["tail", "tail"],
      ["xref", "xref"],
      ["trailer", "trailer"],
      ["prev", "prev"],
      ["catalog", "catalog"],
      ["stm", "stm"],
      ["node", "node"],
      ["font", "font"],
      ["enc", "enc"],
      ["cmap", "cmap"],
      ["object", "object"],
    ]
    for (const [key, field] of regions) {
      const declared = steps.match(new RegExp(`pub ${field}: Region<(\\d+)>`))
      expect(Number(declared?.[1]), field).toBe(REGION_BLOCKS[key])
    }
    // `VisitRegions` names its stream regions `head` and `tail` too.
    const visit = steps.slice(steps.indexOf("pub struct VisitRegions"))
    expect(Number(visit.match(/pub head: Region<(\d+)>/)?.[1])).toBe(REGION_BLOCKS.streamHead)
    expect(Number(visit.match(/pub tail: Region<(\d+)>/)?.[1])).toBe(REGION_BLOCKS.streamTail)
    expect(Number(visit.match(/pub content: Region<(\d+)>/)?.[1])).toBe(REGION_BLOCKS.streamContent)
    expect(BigInt(global(fold, "PAGES_TAG"))).toBe(PAGES_TAG)
    expect(BigInt(global(escrow, "PAGES_TAG"))).toBe(PAGES_TAG)
    expect(Number(global(escrow, "OBJECTS_CLAIM_FIELDS"))).toBe(OBJECTS_CLAIM_FIELDS)
  })

  it("count the nodes a walk folds through", () => {
    expect([2, 3, 4, 5, 8].map(objectsNodes)).toEqual([0, 1, 2, 3, 6])
  })
})

describe("planObjects", () => {
  it("authenticates every page's compressed bytes and absolute offset in tree order", async () => {
    const pdf = classicPdf(TWO_PAGE_BODIES)
    const plan = await planObjects(pdf)
    expect(plan.contents).toHaveLength(2)
    expect(plan.streams).toHaveLength(2)
    for (const stream of plan.streams) {
      const bytes = pdf.subarray(
        stream.compressedOffset,
        stream.compressedOffset + stream.compressedLen,
      )
      expect(pageStreamCommit(bytes, bytes.length)).toBe(stream.compressedCommit)
    }
    const fonts = plan.contents.map(() => plan.fontsCommit)
    expect(plan.pagesCommit).toBe(pagesFold(plan.contents, fonts, plan.streams))
    expect(plan.pagesCommit).not.toBe(pagesFold(plan.contents, fonts, [...plan.streams].reverse()))
    expect(() => pagesFold(plan.contents, fonts, plan.streams.slice(0, 1))).toThrow(
      "every page requires",
    )
  })

  it("ignores a later decoy object whose offset is absent from the active xref table", async () => {
    const plain = await planObjects(classicPdf(TWO_PAGE_BODIES))
    const decoy = await planObjects(
      classicPdf(TWO_PAGE_BODIES, "4 0 obj\n<</Type/Font/Subtype/Type3>>\nendobj\n"),
    )
    expect(decoy.fontsCommit).toBe(plain.fontsCommit)
    expect(decoy.pagesCommit).toBe(plain.pagesCommit)
    expect(decoy.fileCommit).not.toBe(plain.fileCommit)
  })

  it.each(["Encrypt", "XRefStm"])("refuses unsupported trailer /%s", async (key) => {
    await expect(planObjects(classicPdf(TWO_PAGE_BODIES, "", `/${key} 1`))).rejects.toThrow(
      `unsupported /${key}`,
    )
  })

  it("refuses a trailer Size that is not the one table's count", async () => {
    const wrong = classicPdf(TWO_PAGE_BODIES).map((b) => b)
    const text = Buffer.from(wrong).toString("latin1").replace("/Size 8", "/Size 9")
    await expect(planObjects(Buffer.from(text, "latin1"))).rejects.toThrow("trailer Size")
  })

  describe("an incremental update", () => {
    // The update redefines the second page's content and the font; the older definitions stay in
    // the file as bytes no reader follows.
    const updates = new Map<number, string | Uint8Array>([
      [7, contentStream("BT /F1 12 Tf (Total GBP 150.00) Tj ET")],
      [4, "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>"],
    ])

    it("walks the later definition and leaves the older bytes unread", async () => {
      const original = await planObjects(classicPdf(TWO_PAGE_BODIES))
      const updated = await planObjects(incrementalPdf(TWO_PAGE_BODIES, updates))
      const plain = await planObjects(
        classicPdf(TWO_PAGE_BODIES.map((b, i) => updates.get(i + 1) ?? b)),
      )
      expect(updated.contents).toEqual(plain.contents)
      expect(updated.contents[1]).not.toBe(original.contents[1])
      expect(updated.fontsCommit).toBe(plain.fontsCommit)
      expect(updated.leaves.map((l) => l.circuit).slice(0, 3)).toEqual([
        "objectsFile",
        "objectsXref",
        "objectsOpen",
      ])
      const xref = updated.leaves[1]!.inputs.at as { prev_at: number; trailer_at: number }
      expect(xref.prev_at).toBeGreaterThan(0)
      expect(xref.prev_at).toBeLessThan(xref.trailer_at)
    })

    it("reads subsections that do not start at zero and a Size the update did not count", async () => {
      const plan = await planObjects(incrementalPdf(TWO_PAGE_BODIES, updates, 3))
      const state = plan.leaves[2]!.inputs.state as { xref_offsets: number[]; root_num: number }
      expect(state.root_num).toBe(1)
      const bytes = Buffer.from(incrementalPdf(TWO_PAGE_BODIES, updates, 3))
      expect(state.xref_offsets[4]).toBe(bytes.lastIndexOf("4 0 obj"))
      expect(state.xref_offsets[7]).toBe(bytes.lastIndexOf("7 0 obj"))
      expect(state.xref_offsets[3]).toBe(bytes.indexOf("3 0 obj"))
      expect(state.xref_offsets.slice(8).every((o) => o === 0)).toBe(true)
    })

    it("refuses a /Prev that names no older table", async () => {
      await expect(planObjects(classicPdf(TWO_PAGE_BODIES, "", "/Prev 1"))).rejects.toThrow(
        "not a classic xref table",
      )
    })
  })

  describe("a cross-reference stream", () => {
    it.each([false, true])("places offsets and members, predictor=%s", async (predictor) => {
      const classic = await planObjects(classicPdf(TWO_PAGE_BODIES))
      const plan = await planObjects(xrefStreamPdf(TWO_PAGE_BODIES, [2, 3, 4], predictor))
      expect(plan.members).toBe(3)
      expect(plan.contents).toEqual(classic.contents)
      expect(plan.fontsCommit).toBe(classic.fontsCommit)
      expect(plan.leaves.map((l) => l.circuit)).toEqual([
        "objectsFile",
        "objectsXref",
        "objectsOpen",
        "objectsVisit",
        "objectsVisit",
        "objectsVisit",
        "objectsFont",
      ])
      const xref = plan.leaves[1]!.inputs.at as { xref_is_stream: boolean; xref_obj: number }
      expect(xref.xref_is_stream).toBe(true)
      expect(xref.xref_obj).toBe(TWO_PAGE_BODIES.length + 2)
      const state = plan.leaves[2]!.inputs.state as { xref_offsets: number[] }
      const stm = TWO_PAGE_BODIES.length + 1
      expect(state.xref_offsets[2]).toBe(XREF_IN_OBJSTM + stm * 65536)
      expect(state.xref_offsets[4]).toBe(XREF_IN_OBJSTM + stm * 65536 + 2)
      const open = plan.leaves[2]!.inputs.at as { stm_used: boolean; stm_num: number }
      expect(open).toMatchObject({ stm_used: true, stm_num: stm })
      for (let i = 1; i < plan.leaves.length; i++)
        expect(plan.leaves[i]!.stateIn).toBe(plan.leaves[i - 1]!.stateOut)
    })

    it("reads a stream with no members as a table would", async () => {
      const classic = await planObjects(classicPdf(TWO_PAGE_BODIES))
      const plan = await planObjects(xrefStreamPdf(TWO_PAGE_BODIES))
      expect(plan.members).toBe(0)
      expect(plan.pagesCommit).toBe(classic.pagesCommit)
    })
  })

  it("refuses content arrays and DecodeParms rather than omit a stream or reinterpret its bytes", async () => {
    const array: (string | Uint8Array)[] = [...TWO_PAGE_BODIES]
    array[2] = "<</Type/Page/Parent 2 0 R/Contents[5 0 R 7 0 R]>>"
    await expect(planObjects(classicPdf(array))).rejects.toThrow("is not a reference")
    const predictor: (string | Uint8Array)[] = [...TWO_PAGE_BODIES]
    predictor[4] = contentStream("BT /F1 12 Tf (Total 1) Tj ET", "/DecodeParms<</Predictor 1>>")
    await expect(planObjects(classicPdf(predictor))).rejects.toThrow("unsupported /DecodeParms")
  })

  it.each([false, true])(
    "walks referenced resources, inherited=%s, as another authenticated visit",
    async (inheritResources) => {
      const inline = await planObjects(pdfInvoice(INVOICE_LINES))
      const plan = await planObjects(
        pdfInvoice(INVOICE_LINES, 0, {
          resourceValue: "6 0 R",
          inheritResources,
          objects: ["<</Font<</F1 4 0 R>>>>"],
        }),
      )
      expect(plan.nodes).toBe(3)
      expect(plan.fontsCommit).toBe(inline.fontsCommit)
      expect(plan.contents).toEqual(inline.contents)
      expect(plan.pagesCommit).not.toBe(inline.pagesCommit)
      expect(plan.last.pending).toEqual([])
      expect(plan.last.fonts).toEqual(inline.last.fonts)
      for (let i = 1; i < plan.leaves.length; i++)
        expect(plan.leaves[i]!.stateIn).toBe(plan.leaves[i - 1]!.stateOut)
    },
  )

  it("retains pattern and drawn-object checks inside a referenced resource dictionary", async () => {
    const patterned = pdfInvoice(INVOICE_LINES, 0, {
      resourceValue: "6 0 R",
      objects: ["<</Font<</F1 4 0 R>>/Pattern<</P0 7 0 R>>>>"],
    })
    await expect(planObjects(patterned)).rejects.toThrow(/name a \/Pattern/)
    const drawn = pdfInvoice(INVOICE_LINES, 0, {
      resourceValue: "6 0 R",
      objects: [
        "<</Font<</F1 4 0 R>>/XObject<</X0 7 0 R>>>>",
        "<</Type/XObject/Subtype/Image/Width 1/Height 1/Length 0>>\nstream\n\nendstream",
      ],
    })
    const plan = await planObjects(drawn)
    expect(plan.draws).toBe(1)
    expect(plan.leaves.filter((leaf) => leaf.circuit === "objectsDraws")).toHaveLength(1)
  })

  it("refuses a resource reference whose target is missing or not a dictionary", async () => {
    await expect(
      planObjects(pdfInvoice(INVOICE_LINES, 0, { resourceValue: "999 0 R" })),
    ).rejects.toThrow(/resources object 999.*not in the file/)
    await expect(
      planObjects(pdfInvoice(INVOICE_LINES, 0, { resourceValue: "6 0 R", objects: ["[4 0 R]"] })),
    ).rejects.toThrow("resources object 6 is not a dictionary")
  })

  it("walks the demo PDF with one visit per node, each step starting where the last left off", async () => {
    const plan = await planObjects(pdfInvoice(INVOICE_LINES, 3600))
    expect(plan.leaves.map((l) => l.circuit)).toEqual([
      "objectsFile",
      "objectsXref",
      "objectsOpen",
      "objectsVisit",
      "objectsVisit",
      "objectsFont",
    ])
    expect(plan.nodes).toBe(2)
    expect(plan.fonts).toBe(1)
    expect(plan.leaves[0]!.stateIn).toBe(0n)
    for (let i = 1; i < plan.leaves.length; i++) {
      expect(plan.leaves[i]!.stateIn).toBe(plan.leaves[i - 1]!.stateOut)
    }
    expect(plan.leaves[plan.leaves.length - 1]!.stateOut).toBe(stateCommit(plan.last))
    expect(plan.pagesCommit).toBe(pagesFold(plan.contents, [plan.fontsCommit], plan.streams))
  })

  it("refuses a pattern outright and reads what else a page draws through", async () => {
    // A tiling pattern's content stream draws text no lane reads, and no read tells it from a
    // shading pattern, so any pattern is refused where an XObject and an annotation are read.
    const patterned = pdfInvoice(INVOICE_LINES, 0, { resources: "/Pattern<</P0 6 0 R>>" })
    await expect(planObjects(patterned)).rejects.toThrow(/name a \/Pattern, which no lane reads/)

    // An image XObject and an annotation with no appearance stream: planned, one draw entry each.
    // What refuses a form subtype or an `/AP` is the `draws` step's own assertion.
    const drawn = pdfInvoice(INVOICE_LINES, 0, {
      resources: "/XObject<</X0 6 0 R>>",
      page: "/Annots[7 0 R]",
      objects: [
        "<</Type/XObject/Subtype/Image/Width 1/Height 1/Length 0>>\nstream\n\nendstream",
        "<</Type/Annot/Subtype/Link/Rect[0 0 1 1]>>",
      ],
    })
    const plan = await planObjects(drawn)
    expect(plan.draws).toBe(2)
    expect(plan.leaves.filter((l) => l.circuit === "objectsDraws")).toHaveLength(1)
  })

  describe("a form XObject", () => {
    it("is read in a batch of its own, its image in the next", async () => {
      const plan = await planObjects(classicPdf(TEXT_FREE_FORM_BODIES))
      const batches = plan.leaves.filter((l) => l.circuit === "objectsDraws")
      expect(batches).toHaveLength(2)
      expect(plan.draws).toBe(2)
      const first = batches[0]!.inputs as {
        at: { num: number; live: boolean }[]
        form: { p_len: number }
      }
      expect(first.at[0]).toMatchObject({ live: true, num: 5 })
      expect(first.form.p_len).toBeGreaterThan(0)
      expect(plan.leaves.at(-1)!.stateOut).toBe(stateCommit(plan.last))
    })

    it("starts a batch at every form, so a form never sits past the first slot", async () => {
      // Two images, a form, then one more image under the form on the page's map.
      const bodies = formBodies("q /Im1 Do Q", "/XObject<</Im1 6 0 R>>").map((b, i) =>
        i === 2
          ? "<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>/XObject<</A 6 0 R/B 6 0 R/Fx 5 0 R/C 6 0 R>>>>/Contents 7 0 R>>"
          : b,
      )
      const plan = await planObjects(classicPdf(bodies))
      const slots = plan.leaves
        .filter((l) => l.circuit === "objectsDraws")
        .map((l) =>
          (l.inputs.at as { num: number; live: boolean }[]).filter((a) => a.live).map((a) => a.num),
        )
      expect(slots).toEqual([
        [5, 6],
        [6, 6, 6],
      ])
    })

    it("reads a form drawn inside a form under the same rule", async () => {
      const plan = await planObjects(classicPdf(NESTED_FORM_BODIES))
      expect(plan.draws).toBe(3)
      expect(plan.leaves.filter((l) => l.circuit === "objectsDraws")).toHaveLength(3)
    })

    it("refuses a form that shows text", async () => {
      await expect(planObjects(classicPdf(TEXT_FORM_BODIES))).rejects.toThrow(
        "form XObject 5 shows text, which no lane reads",
      )
    })

    it("refuses a form longer than the inflate bound", async () => {
      const bodies = formBodies(`q ${incompressible(3000)} Q`)
      await expect(planObjects(classicPdf(bodies))).rejects.toThrow(
        /form XObject 5 is \d+ compressed bytes; the proof inflates 2048/,
      )
    })

    it("refuses a form naming a pattern or resources through a reference", async () => {
      await expect(
        planObjects(classicPdf(formBodies("q Q", "/Pattern<</P1 6 0 R>>"))),
      ).rejects.toThrow("form XObject 5's resources name a /Pattern, which no lane reads")
      const referenced = formBodies("q Q").map((b, i) =>
        i === 4
          ? contentStream("q Q", "/Type/XObject/Subtype/Form/BBox[0 0 1 1]/Resources 6 0 R")
          : b,
      )
      await expect(planObjects(classicPdf(referenced))).rejects.toThrow(
        "form XObject 5's /Resources is not an inline dictionary",
      )
    })
  })

  it("reads an /Annots array named by reference as one more visit", async () => {
    const referenced = await planObjects(classicPdf(ANNOTS_REF_BODIES))
    expect(referenced.nodes).toBe(3)
    expect(referenced.draws).toBe(2)
    expect(referenced.last.pending).toEqual([])
    const bodies: (string | Uint8Array)[] = [...ANNOTS_REF_BODIES]
    bodies[2] = (bodies[2] as string).replace("/Annots 6 0 R", "/Annots[7 0 R 8 0 R]")
    const inline = await planObjects(classicPdf(bodies))
    expect(inline.nodes).toBe(2)
    const drawn = (plan: Awaited<ReturnType<typeof planObjects>>) =>
      plan.leaves
        .filter((l) => l.circuit === "objectsDraws")
        .map((l) => (l.inputs.at as { num: number; kind: number }[]).map((a) => [a.num, a.kind]))
    expect(drawn(referenced)).toEqual(drawn(inline))
    expect(referenced.fontsCommit).toBe(inline.fontsCommit)
    const visit = referenced.leaves[5]!.inputs.state as { pending: number[]; sp: number }
    expect(visit.sp).toBe(1)
    expect(visit.pending[0]).toBe(PENDING_ANNOTS + 6)
  })

  it("carries every font a map of thirteen names, and refuses one past the map's bound", async () => {
    const plan = await planObjects(classicPdf(manyFontsBodies(13)))
    expect(plan.fonts).toBe(13)
    expect(plan.leaves.filter((l) => l.circuit === "objectsFont")).toHaveLength(13)
    expect(plan.last.fonts).toHaveLength(13)
    await expect(planObjects(classicPdf(manyFontsBodies(FONTMAP_MAX + 1)))).rejects.toThrow(
      `names ${FONTMAP_MAX + 1} fonts; the proof reads ${FONTMAP_MAX}`,
    )
  })

  it("plans a Type0 font whose two-byte CMap declares its lowest code last", async () => {
    const plan = await planObjects(classicPdf(TYPE0_BODIES))
    expect(plan.fonts).toBe(1)
    const table = plan.leaves[2]!.inputs.table as {
      font_count: number
      row_count: number
      fonts: { width: number }[]
    }
    expect(table.font_count).toBe(1)
    expect(table.fonts[0]!.width).toBe(2)
    expect(table.row_count).toBe(2)
    expect(plan.leaves.at(-1)!.circuit).toBe("objectsFont")
  })

  it("refuses a file with no PDF in it", async () => {
    await expect(planObjects(new TextEncoder().encode("not a document"))).rejects.toBeInstanceOf(
      ObjectsRefused,
    )
  })
})
