/**
 * The wallet route's invoice proof, rebuilt into deposit arguments, and refused before any
 * transaction when it is not of the invoice being paid.
 *
 * The leaves are the demo invoice's, executed by the committed leaf circuits rather than proved: the
 * builder reads claims out of public inputs and never verifies a proof, which is the escrow's job.
 */

import { beforeAll, describe, expect, it } from "vitest"

import { binaryToBytes, canonicalizeBody, verifyMessage } from "@obsidion/mail-core"

import { executeLeaves } from "../../../mail-extension/test/tree/execute.ts"
import { printedMessage } from "../../../mail-extension/test/e2e/message.ts"
import { INVOICE } from "../../../mail-extension/test/e2e/invoice.ts"
import { toPublicInputs, type RangeClaim } from "../../../mail-extension/src/prove/tree/claim.js"
import { LEAF_PROOF_SIZE, VKEY_SIZE } from "../../../mail-extension/src/prove/tree/constants.js"
import { dkimKeyHashOf, modulusOf } from "../../../mail-extension/src/prove/tree/dkim.js"
import { payeeDomainHash } from "../../../mail-extension/src/prove/tree/sender.js"
import { buildInvoiceWitness, InvoiceProofRefused, type InvoiceProofInput } from "../src/pay/invoiceDeposit.js"

const message = printedMessage()
const NOW = 1789000000
const key = { fields: new Array<string>(VKEY_SIZE).fill("0x01"), hash: "0x0" }
const lock = `0x${payeeDomainHash(INVOICE.domain).toString(16)}`

let claims: RangeClaim[] = []

const proofOf = (of: RangeClaim[]): InvoiceProofInput => ({
  raw: Buffer.from(message.raw).toString("base64"),
  leaves: of.map((claim) => ({
    publicInputs: toPublicInputs(claim),
    proofFields: new Array<string>(LEAF_PROOF_SIZE).fill("0x0"),
  })),
  keys: { leaf: key, leafFinal: key, leafB64: key },
})

const build = (proof: InvoiceProofInput, payeeDomain: string = INVOICE.domain, payeeLock = lock) =>
  buildInvoiceWitness({ proof, payeeDomain, payeeLock, now: NOW, lookupKey: message.lookupKey! })

beforeAll(async () => {
  const verification = await verifyMessage(message.raw, { lookupKey: message.lookupKey! })
  const body = binaryToBytes(canonicalizeBody(verification.signedBody!, "relaxed"))
  claims = (await executeLeaves(body, INVOICE.domain)).claims
}, 120_000)

describe("the wallet route's invoice witness", () => {
  it("is rebuilt from the message and the leaves' own public inputs", async () => {
    const witness = await build(proofOf(claims))
    expect(witness.leafCount).toBe(claims.length)
    // The keys, then one capsule a leaf.
    expect(witness.capsules).toHaveLength(claims.length + 1)
    expect(witness.signingDomain).toBe(INVOICE.domain)
    const verification = await verifyMessage(message.raw, { lookupKey: message.lookupKey! })
    expect(witness.dkimKeyHash).toBe(
      dkimKeyHashOf(INVOICE.domain, await modulusOf(verification.preimage!.publicKey)),
    )
  })

  it("refuses leaves over another body", async () => {
    const other = claims.map((claim) => ({ ...claim, bodyDigest: ["0x1", "0x2"] as [string, string] }))
    await expect(build(proofOf(other))).rejects.toThrow(InvoiceProofRefused)
    await expect(build(proofOf(other))).rejects.toThrow(/another body/)
  })

  it("refuses a message from another payee", async () => {
    await expect(build(proofOf(claims), "nordwind.example")).rejects.toThrow(/is from acme\.com/)
  })

  it("refuses an escrow locked to another payee", async () => {
    const elsewhere = `0x${payeeDomainHash("nordwind.example").toString(16)}`
    await expect(build(proofOf(claims), INVOICE.domain, elsewhere)).rejects.toThrow(/do not name acme\.com/)
  })

  it("refuses a proof of the wrong size", async () => {
    await expect(build(proofOf([...claims, ...claims]))).rejects.toThrow(/takes 1 leaves/)
  })
})
