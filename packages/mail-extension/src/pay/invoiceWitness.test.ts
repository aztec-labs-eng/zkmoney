import { beforeEach, describe, expect, it, vi } from "vitest"
import { browserInvoiceWitness } from "./invoiceWitness"
import { pdfProofOpen } from "./pdfProof"
import { boundFixture, keyFixture, proofFields } from "../../test/tree/boundFixtures"
import { fileFlush } from "../prove/objects/state"
import { toField } from "../prove/tree/field"
import { PAGE_LEAF_FIELDS } from "../prove/tree/witness"
import { INFLATE_CLAIM_FIELDS } from "../prove/inflate/claim"
import {
  PDF_V3_KEYS_SLOT,
  PDF_V3_BODY_SLOT,
  PDF_V3_STREAM_BASE,
  PDF_V3_PAGE_BASE,
  PDF_V3_OBJECTS_SLOT,
} from "../prove/tree/pdfCapsules"
import type { StoredProof } from "../prove/queue/store"
const seams = vi.hoisted(() => ({ pdf: null as any, signedBody: "", signedHeader: "" }))
vi.mock("@obsidion/mail-core", async (original) => ({
  ...(await original<typeof import("@obsidion/mail-core")>()),
  verifyMessage: async () => ({
    outcome: "verified-and-aligned",
    fromDomain: "supplier.example",
    signedBody: seams.signedBody,
    preimage: { publicKey: "key", header: seams.signedHeader },
    signatures: [{ outcome: "verified-and-aligned", signingDomain: "supplier.example" }],
  }),
}))
vi.mock("../prove/tree/dkim", () => ({
  HEADER_MAX_LEN: 1024,
  dkimKeyHashOf: () => 42n,
  modulusOf: async () => 1n,
  dkimWitnessFields: async () => ["1"],
}))
vi.mock("../prove/tree/sender", async (original) => ({
  ...(await original<typeof import("../prove/tree/sender")>()),
  payeeDomainHash: () => 7n,
}))
vi.mock("../prove/tree/witness", async (original) => ({
  ...(await original<typeof import("../prove/tree/witness")>()),
  invoiceExtras: async () => ({ now: 1, dkim: ["1"], candidates: ["2"] }),
}))
vi.mock("../prove/attachment", () => ({
  attachmentProofs: () => seams.pdf,
  attachmentOpen: () => (seams.pdf ? [] : ["PDF objects: unsupported object"]),
}))
let proof: StoredProof, raw: string
const key = keyFixture(5)
const keys = { inflate: key, page: key, objects: key, node: key }
beforeEach(() => {
  const fixture = boundFixture()
  seams.signedBody = fixture.bodyText
  seams.signedHeader = fixture.headers
  raw = btoa(`${fixture.headers}\r\n\r\n${fixture.bodyText}`)
  const lane = { publicInputs: Array(INFLATE_CLAIM_FIELDS).fill("1"), proofFields: proofFields() }
  seams.pdf = {
    inflate: lane,
    streams: [lane],
    roots: [
      { isNode: true, publicInputs: Array(PAGE_LEAF_FIELDS).fill("3"), proofFields: proofFields() },
    ],
    objects: {
      publicInputs: [
        "5",
        "6",
        toField(
          fileFlush(BigInt(fixture.claim.stateOut), {
            value: BigInt(fixture.claim.carryOut.value),
            len: fixture.claim.carryOut.len,
          }),
        ),
        toField(fixture.claim.countOut),
      ],
      proofFields: proofFields(),
    },
  }
  proof = {
    bodyDigest: fixture.claim.range.bodyDigest
      .map((field) => BigInt(field).toString(16).padStart(32, "0"))
      .join(""),
    leaves: [{ claim: fixture.claim.range, proofFields: proofFields() }],
    keys: {
      leaf: fixture.proof.keys[0]!,
      leafFinal: fixture.proof.keys[1]!,
      leafB64: fixture.proof.keys[2]!,
    },
    attachment: { pages: { proved: true, proof: { senderCommit: "7" } } },
    attachmentKeys: keys,
    attachmentCandidates: ["0x123"],
    format: "pdf-bound-v3",
    boundBody: fixture.proof,
  } as StoredProof
})
describe("complete client PDF witness", () => {
  const input = () => ({
    raw,
    proof,
    payeeDomain: "supplier.example",
    readAttachmentKeys: vi.fn(async () => keys),
  })
  it("hands off one authenticated body and every page/stream through the v3 capsule ABI", async () => {
    const args = input(),
      result = await browserInvoiceWitness(args)
    expect(result.pageRootCount).toBe(1)
    expect(result.format).toBe("pdf-bound-v3")
    expect(result.candidates).toEqual(["0x123"])
    expect(result.capsules.map((c) => c.slot)).toEqual([
      PDF_V3_KEYS_SLOT,
      PDF_V3_BODY_SLOT,
      PDF_V3_STREAM_BASE,
      PDF_V3_PAGE_BASE,
      PDF_V3_OBJECTS_SLOT,
    ])
    expect(result.dkimKeyHash).toBe("42")
    expect(args.readAttachmentKeys).not.toHaveBeenCalled()
  })
  it("recovers keys for a v3 proof with uncached attachment keys", async () => {
    delete proof.attachmentKeys
    const args = input()
    await browserInvoiceWitness(args)
    expect(args.readAttachmentKeys).toHaveBeenCalledTimes(1)
  })
  it("keeps the displayed PDF proof incomplete until the full body and file binding agree", () => {
    expect(pdfProofOpen(proof)).toEqual([])
    seams.pdf.objects.publicInputs[2] = "1"
    expect(pdfProofOpen(proof).join("; ")).toContain("objects proof does not bind")
    delete proof.boundBody
    expect(pdfProofOpen(proof).join("; ")).toContain("complete signed-body file binding")
  })
  it("refuses an older PDF proof without complete bound body data", async () => {
    delete proof.boundBody
    await expect(browserInvoiceWitness(input())).rejects.toThrow(
      /regenerated with complete file binding/,
    )
  })
  it("refuses v2 data even if all attachment fields are present", async () => {
    Object.assign(proof, { format: "pdf-bound-v2" })
    expect(pdfProofOpen(proof).join("; ")).toContain("Regenerate the PDF proof")
    await expect(browserInvoiceWitness(input())).rejects.toThrow(
      /regenerated with complete file binding/,
    )
  })
  it("refuses a PDF whose MIME boundary is absent from the authenticated headers", async () => {
    seams.signedHeader = "from:billing@supplier.example"
    await expect(browserInvoiceWitness(input())).rejects.toThrow(/MIME/)
  })
  it("refuses an authenticated outer boundary different from the delivered one", async () => {
    seams.signedHeader = seams.signedHeader.replace(/boundary="[^"]+"/, 'boundary="other"')
    await expect(browserInvoiceWitness(input())).rejects.toThrow(/MIME boundary differs/)
  })
  it("refuses a PDF with an open proof seam", async () => {
    seams.pdf = null
    await expect(browserInvoiceWitness(input())).rejects.toThrow(
      "The PDF proof is incomplete. PDF objects: unsupported object",
    )
  })
  it("refuses a cached proof for another signed body", async () => {
    proof.bodyDigest = "wrong"
    await expect(browserInvoiceWitness(input())).rejects.toThrow("another email body")
  })
  it("refuses another objects file even if its other attachment proofs are present", async () => {
    seams.pdf.objects.publicInputs[2] = "1"
    await expect(browserInvoiceWitness(input())).rejects.toThrow(/objects proof does not bind/)
  })
  it("refuses omitted later streams and swapped key arrays", async () => {
    seams.pdf.streams = []
    await expect(browserInvoiceWitness(input())).rejects.toThrow(/one authenticated stream/)
    seams.pdf.streams = [seams.pdf.inflate]
    proof.boundBody!.keys[0]!.fields[0] = "0"
    await expect(browserInvoiceWitness(input())).rejects.toThrow(/hash does not bind/)
  })
})
