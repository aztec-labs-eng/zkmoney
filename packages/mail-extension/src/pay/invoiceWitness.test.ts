import { beforeEach, describe, expect, it, vi } from "vitest"
import { browserInvoiceWitness } from "./invoiceWitness"
import { fromPublicInputs } from "../prove/tree/claim"
import { CLAIM_FIELDS, LEAF_PROOF_SIZE, VKEY_SIZE } from "../prove/tree/constants"
import { BOUND_OBJECTS_CLAIM_FIELDS, PAGE_LEAF_FIELDS, ATTACHMENT_CAPSULE_BASE } from "../prove/tree/witness"
import type { StoredProof } from "../prove/queue/store"

const seams = vi.hoisted(() => ({ whole: {} as unknown, pdf: null as unknown }))
vi.mock("@obsidion/mail-core", async (original) => ({
  ...(await original<typeof import("@obsidion/mail-core")>()),
  verifyMessage: async () => ({
    outcome: "verified-and-aligned",
    fromDomain: "supplier.example",
    signedBody: "body\r\n",
    preimage: { publicKey: "key" },
    signatures: [{ outcome: "verified-and-aligned", signingDomain: "supplier.example" }],
  }),
}))
vi.mock("../prove/tree/claim", async (original) => ({
  ...(await original<typeof import("../prove/tree/claim")>()),
  foldClaims: () => seams.whole,
}))
vi.mock("../prove/tree/dkim", () => ({ dkimKeyHashOf: () => 42n, modulusOf: async () => 1n }))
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
  attachmentOpen: () => ["PDF objects: the document uses an unsupported object"],
}))

const key = { fields: Array(VKEY_SIZE).fill("0x1"), hash: "1" }
const keys = { inflate: key, page: key, objects: key, node: key }
let proof: StoredProof
beforeEach(async () => {
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("body\r\n"))).toString(
    "hex",
  )
  const claim = fromPublicInputs(Array(CLAIM_FIELDS).fill("0x0"))
  claim.bodyDigest = [`0x${digest.slice(0, 32)}`, `0x${digest.slice(32)}`]
  claim.senderCommit = "0"
  seams.whole = claim
  seams.pdf = {
    inflate: { publicInputs: Array(5).fill("1"), proofFields: Array(LEAF_PROOF_SIZE).fill("2") },
    roots: [
      { isNode: true, publicInputs: Array(PAGE_LEAF_FIELDS).fill("3"), proofFields: Array(LEAF_PROOF_SIZE).fill("4") },
    ],
    objects: {
      publicInputs: Array(BOUND_OBJECTS_CLAIM_FIELDS).fill("5"),
      proofFields: Array(LEAF_PROOF_SIZE).fill("6"),
    },
  }
  proof = {
    bodyDigest: digest,
    leaves: [{ claim, proofFields: Array(LEAF_PROOF_SIZE).fill("7") }],
    keys: { leaf: key, leafFinal: key, leafB64: key },
    attachment: { pages: { proved: true, proof: { senderCommit: "7" } } },
    attachmentKeys: keys,
    attachmentCandidates: ["0x123"],
  } as StoredProof
})

describe("the client PDF witness", () => {
  const input = () => ({
    raw: btoa("signed message"),
    proof,
    payeeDomain: "supplier.example",
    readAttachmentKeys: vi.fn(async () => keys),
  })
  it("includes all attachment capsules when only the PDF names the supplier", async () => {
    const args = input()
    const result = await browserInvoiceWitness(args)
    expect(result.pageRootCount).toBe(1)
    expect(result.format).toBe("pdf-bound-v1")
    expect(result.candidates).toEqual(["0x123"])
    expect(result.capsules.map((c) => c.slot)).toEqual([
      1,
      2,
      ATTACHMENT_CAPSULE_BASE,
      ATTACHMENT_CAPSULE_BASE + 1,
      ATTACHMENT_CAPSULE_BASE + 5,
    ])
    expect(result.dkimKeyHash).toBe("42")
    expect(args.readAttachmentKeys).not.toHaveBeenCalled()
  })
  it("recovers verification keys for an older cached proof without re-proving it", async () => {
    delete proof.attachmentKeys
    const args = input()
    await browserInvoiceWitness(args)
    expect(args.readAttachmentKeys).toHaveBeenCalledTimes(1)
  })
  it("refuses a PDF with an open proof seam", async () => {
    seams.pdf = null
    await expect(browserInvoiceWitness(input())).rejects.toThrow(
      "The PDF proof is incomplete. PDF objects: the document uses an unsupported object",
    )
  })
  it("refuses a cached proof for another signed body", async () => {
    proof.bodyDigest = "wrong"
    await expect(browserInvoiceWitness(input())).rejects.toThrow("another email body")
  })
})
