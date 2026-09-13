/**
 * The objects seams as `invoice_escrow::attachment::join_attachment` holds them, on this side: every
 * page root read through the objects root's font table, and its page fold is every page the roots
 * close, in order. `attachmentProofs` hands the escrow nothing until both hold.
 */

import { describe, expect, it } from "vitest"

import { attachmentOpen, attachmentProofs, objectsSeams, type AttachmentProof, type PagesProof } from "../../src/prove/attachment"
import type { PageLeafClaim } from "../../src/prove/page/witness"
import { pagesFold } from "../../src/prove/objects/state"
import type { ObjectsProof } from "../../src/prove/objects/prove"
import { toField } from "../../src/prove/tree/field"

const FONTS = 55n

/** One page's roots: a leading root and the one that closes the page. */
const root = (contentStateOut: bigint, last: boolean, fontsCommit = FONTS) => ({
  claim: { contentStateOut, fontsCommit, last } as unknown as PageLeafClaim,
  publicInputs: ["0x1"],
  proofFields: ["0x2"],
  isNode: false,
})

const pages = (roots: ReturnType<typeof root>[]): PagesProof =>
  ({ roots, open: [], leafCount: roots.length }) as unknown as PagesProof

const FILE = 77n

const objects = (pagesCommit: bigint, fontsCommit = FONTS): ObjectsProof =>
  ({
    publicInputs: [toField(fontsCommit), toField(pagesCommit), toField(FILE), toField(700)],
    proofFields: ["0x3"],
    fontsCommit: toField(fontsCommit),
    pagesCommit: toField(pagesCommit),
    fileCommit: toField(FILE),
    fileLen: 700,
    leafCount: 5,
    nodeCount: 3,
    open: [],
    ms: 0,
  }) as ObjectsProof

describe("objectsSeams", () => {
  it("closes when every root reads the file's table and the fold is its pages", () => {
    const roots = [root(10n, false), root(11n, true), root(12n, true)]
    expect(objectsSeams(objects(pagesFold([11n, 12n], [FONTS, FONTS])), pages(roots))).toEqual([])
  })

  it("refuses a root read through another table", () => {
    const roots = [root(11n, true), root(12n, true, 56n)]
    expect(objectsSeams(objects(pagesFold([11n, 12n], [FONTS, 56n])), pages(roots))).toEqual([
      "a page root read through another font table",
    ])
  })

  it("refuses a page the fold does not hold", () => {
    const roots = [root(11n, true)]
    expect(objectsSeams(objects(pagesFold([11n, 12n], [FONTS, FONTS])), pages(roots))).toEqual([
      "the page set is not the file's",
    ])
  })

  it("refuses pages folded in another order", () => {
    const roots = [root(11n, true), root(12n, true)]
    expect(objectsSeams(objects(pagesFold([12n, 11n], [FONTS, FONTS])), pages(roots))).toEqual([
      "the page set is not the file's",
    ])
  })
})

describe("attachmentProofs", () => {
  const closed = (): AttachmentProof => ({
    stream: {
      proved: true,
      proof: {
        lane: { publicInputs: ["0x4"], proofFields: ["0x5"] },
        seams: { verifies: true, decodedBytes: true, window: true, closed: true },
      } as never,
    },
    pages: { proved: true, proof: pages([root(11n, true)]) },
    objects: { proved: true, proof: objects(pagesFold([11n], [FONTS])) },
  })

  it("hands over the three lanes once every seam holds", () => {
    const out = attachmentProofs(closed())
    expect(out?.inflate.publicInputs).toEqual(["0x4"])
    expect(out?.roots).toHaveLength(1)
    expect(out?.objects.proofFields).toEqual(["0x3"])
  })

  it("hands over nothing while a lane is refused or a seam is open", () => {
    const refused = { ...closed(), objects: { proved: false as const, refusal: "no" } }
    expect(attachmentProofs(refused)).toBeNull()
    const mismatched = closed()
    mismatched.objects = { proved: true, proof: objects(pagesFold([99n], [FONTS])) }
    expect(attachmentProofs(mismatched)).toBeNull()
  })

  it("reports a failed objects proof even when the email, stream and pages completed", () => {
    const partial = closed()
    partial.objects = { proved: false, refusal: "an indirect /Annots is unsupported" }
    expect(attachmentOpen(partial)).toEqual(["PDF objects: an indirect /Annots is unsupported"])
    expect(attachmentProofs(partial)).toBeNull()
  })

  it("retains all independent proof failures instead of suggesting another identical run", () => {
    const partial: AttachmentProof = {
      stream: { proved: false, refusal: "the stream crosses a decoded window" },
      pages: { proved: false, refusal: "page 1 has an unsupported font" },
      objects: { proved: false, refusal: "the PDF object tree cannot be walked" },
    }
    expect(attachmentOpen(partial)).toEqual([
      "Content stream: the stream crosses a decoded window",
      "Pages: page 1 has an unsupported font",
      "PDF objects: the PDF object tree cannot be walked",
    ])
  })

  it("reports an open objects-to-pages join even when all proofs individually succeeded", () => {
    const partial = closed()
    partial.objects = { proved: true, proof: objects(pagesFold([99n], [FONTS])) }
    expect(attachmentOpen(partial)).toEqual(["the page set is not the file's"])
  })
})
