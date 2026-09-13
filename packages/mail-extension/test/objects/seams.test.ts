import { describe, expect, it } from "vitest"
import {
  attachmentOpen,
  attachmentProofs,
  objectsSeams,
  type AttachmentProof,
  type PagesProof,
  type PageStreamProof,
} from "../../src/prove/attachment"
import type { PageLeafClaim } from "../../src/prove/page/witness"
import { pagesFold } from "../../src/prove/objects/state"
import type { ObjectsProof } from "../../src/prove/objects/prove"
import { toField } from "../../src/prove/tree/field"
const FONTS = 55n
const streams = (contents: bigint[]): PageStreamProof[] =>
  contents.map(
    (content, page) =>
      ({
        page,
        part: 0,
        claim: {
          compressedCommit: toField(100 + page),
          compressedOffset: 1000 + 100 * page,
          compressedLen: 80,
          contentCommit: toField(content),
          closed: true,
        },
        lane: { publicInputs: ["0x4"], proofFields: ["0x5"] },
        seams: { verifies: true, decodedBytes: true, window: true, closed: true },
      } as PageStreamProof),
  )
const metadata = (items: PageStreamProof[]) =>
  items.map(({ claim }) => ({
    compressedCommit: BigInt(claim.compressedCommit),
    compressedOffset: claim.compressedOffset,
    compressedLen: claim.compressedLen,
  }))
const fold = (contents: bigint[], fonts = contents.map(() => FONTS)) =>
  pagesFold(contents, fonts, metadata(streams(contents)))
const root = (contentStateOut: bigint, pageIndex = 0, fontsCommit = FONTS) => ({
  claim: { pageIndex, contentStateOut, fontsCommit, last: true } as PageLeafClaim,
  publicInputs: ["0x1"],
  proofFields: ["0x2"],
  isNode: false,
})
const pages = (contents: bigint[]): PagesProof =>
  ({
    roots: contents.map((content, i) => root(content, i)),
    open: [],
    leafCount: contents.length,
  } as unknown as PagesProof)
const objects = (pagesCommit: bigint): ObjectsProof => ({
  publicInputs: [toField(FONTS), toField(pagesCommit), toField(77), toField(700)],
  proofFields: ["0x3"],
  fontsCommit: toField(FONTS),
  pagesCommit: toField(pagesCommit),
  fileCommit: toField(77),
  fileLen: 700,
  leafCount: 5,
  nodeCount: 3,
  open: [],
  ms: 0,
})
const closed = (): AttachmentProof => ({
  streams: { proved: true, proofs: streams([11n]) },
  stream: { proved: true, proof: streams([11n])[0]! },
  pages: { proved: true, proof: pages([11n]) },
  objects: { proved: true, proof: objects(fold([11n])) },
})

describe("all-page authenticated stream joins", () => {
  it("joins every page, font table, compressed span and content state", () => {
    expect(objectsSeams(objects(fold([11n, 12n])), pages([11n, 12n]), streams([11n, 12n]))).toEqual(
      [],
    )
  })
  it("refuses missing stream metadata and legacy cached proofs", () => {
    expect(objectsSeams(objects(fold([11n])), pages([11n]))).toContain(
      "the file is missing an authenticated stream for every page",
    )
    const old = closed()
    delete old.streams
    expect(attachmentProofs(old)).toBeNull()
  })
  it.each(["compressedCommit", "compressedOffset", "compressedLen"] as const)(
    "refuses substitution of %s on the second page",
    (field) => {
      const altered = streams([11n, 12n])
      const claim = altered[1]!.claim
      if (field === "compressedCommit") claim[field] = toField(999)
      else claim[field] += 1
      expect(objectsSeams(objects(fold([11n, 12n])), pages([11n, 12n]), altered)).toContain(
        "the page set is not the file's",
      )
    },
  )
  it("refuses omitted or reordered pages", () => {
    expect(objectsSeams(objects(fold([11n, 12n])), pages([11n]), streams([11n]))).toContain(
      "the page set is not the file's",
    )
    expect(
      objectsSeams(objects(fold([12n, 11n])), pages([11n, 12n]), streams([11n, 12n])),
    ).toContain("the page set is not the file's")
  })
  it("refuses another font table", () => {
    const page = pages([11n])
    page.roots[0]!.claim.fontsCommit++
    expect(objectsSeams(objects(fold([11n])), page, streams([11n]))).toContain(
      "a page root read through another font table",
    )
  })
  it("hands over all streams only after every seam closes", () => {
    const proof = attachmentProofs(closed())!
    expect(proof.streams).toHaveLength(1)
    expect(proof.objects.proofFields).toEqual(["0x3"])
    const failed = closed()
    failed.objects = { proved: false, refusal: "unsupported object" }
    expect(attachmentProofs(failed)).toBeNull()
    expect(attachmentOpen(failed)).toEqual(["PDF objects: unsupported object"])
  })
  it("keeps proof joins valid after Chrome storage serializes bigint fields", () => {
    const saved = JSON.parse(JSON.stringify(closed(), (_key, value) => typeof value === "bigint" ? toField(value) : value)) as AttachmentProof
    expect(attachmentOpen(saved)).toEqual([])
    expect(attachmentProofs(saved)).not.toBeNull()
  })
  it("preserves all independent failures", () => {
    const failed: AttachmentProof = {
      stream: { proved: false, refusal: "failed" },
      streams: { proved: false, refusal: "page stream failed" },
      pages: { proved: false, refusal: "page font failed" },
      objects: { proved: false, refusal: "xref failed" },
    }
    expect(attachmentOpen(failed)).toEqual([
      "Content stream: page stream failed",
      "Pages: page font failed",
      "PDF objects: xref failed",
    ])
  })
})
