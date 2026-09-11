/**
 * The extractor enters the existing cryptographic body -> inflate -> page pipeline. Every lane
 * generates and verifies a real UltraHonk proof; no mocked proof, claimed font binding, or payment
 * authorization is supplied. This is deliberately a lane integration test: the existing objects
 * circuit does not publish its PDF file commitment or walk xref revisions, and the production
 * pipeline does not run it. Consequently this test cannot establish authenticated settlement.
 */
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { binaryToBytes, canonicalizeBody, verifyMessage } from "@obsidion/mail-core"
import { extractAndPreflightInvoice } from "../../src/invoice/evidenceAdapter"
import { pdfParts } from "../../src/invoice/total"
import { ibanHash } from "../../src/pay/bridgeWebhook"
import { finalizeDestination } from "../../src/pay/destination"
import { planPages, streamOpen } from "../../src/prove/attachment"
import { proveInvoice } from "../../src/prove/pipeline"
import { claimFromPublicInputs } from "../../src/prove/page/witness"
import { replay } from "../../src/prove/tree/candidates"
import { foldClaims } from "../../src/prove/tree/claim"
import { CAND_CHAIN_SEED, KIND_BASE64 } from "../../src/prove/tree/constants"
import { createNodePort } from "../../src/prove/tree/nodePort"
import type { CircuitId, ProvedCircuit, ProvingPort } from "../../src/prove/tree/port"
import { packDigest } from "../../src/prove/tree/sha256"
import { payeeDomainHash } from "../../src/prove/tree/sender"
import { attachmentCapsules } from "../../src/prove/tree/witness"
import {
  PROOF_INVOICE_DOMAIN,
  PROOF_INVOICE_IBAN,
  PROOF_INVOICE_NOW,
  syntheticEvidenceInvoice,
} from "./syntheticEvidenceInvoice"

describe.runIf(process.env.PROVE === "1")("synthetic extractor into actual invoice proofs", () => {
  it(
    "proves the complete available lanes and rejects altered public claims",
    async () => {
      const fixture = syntheticEvidenceInvoice()
      const verification = await verifyMessage(fixture.raw, {
        now: PROOF_INVOICE_NOW * 1000,
        lookupKey: fixture.lookupKey,
      })
      expect(verification.outcome).toBe("verified-and-aligned")
      const changedMessage = new Uint8Array(fixture.raw)
      changedMessage[changedMessage.length - 5] ^= 1
      const changedVerification = await verifyMessage(changedMessage, {
        now: PROOF_INVOICE_NOW * 1000,
        lookupKey: fixture.lookupKey,
      })
      expect(changedVerification.outcome).not.toBe("verified-and-aligned")
      const signedBody = canonicalizeBody(verification.signedBody!, "relaxed")
      const body = binaryToBytes(signedBody)
      expect(pdfParts(fixture.headers, signedBody)).toEqual([fixture.pdf])

      const preflight = await extractAndPreflightInvoice(fixture.pdf)
      expect(preflight.status).toBe("proof-preflight")
      expect(preflight.amount?.minor).toBe("8000000")
      expect(preflight.destination?.value).toBe(PROOF_INVOICE_IBAN)
      expect(preflight.settlementAuthorized).toBe(false)

      const plan = await planPages(fixture.pdf, PROOF_INVOICE_DOMAIN)
      const records = plan.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates))
      expect(records).toEqual(preflight.records)
      expect(records.map((record) => record.minor)).toEqual([
        10000000n,
        2000000n,
        12000000n,
        3000000n,
        1000000n,
        8000000n,
      ])
      const selectedLink = preflight.links.find(
        (link) => link.candidateId === preflight.amount!.candidateId,
      )!
      expect(records[selectedLink.recordIndex]!.minor.toString()).toBe(preflight.amount!.minor)
      const candidateChain = replay(CAND_CHAIN_SEED, records)

      const threads = Number(process.env.INVOICE_PROOF_THREADS ?? 8)
      if (!Number.isSafeInteger(threads) || threads < 1)
        throw new Error("Invalid proof thread count")
      const underlying = await createNodePort({ threads, log: (message) => console.log(message) })
      const generated: { circuit: CircuitId; proof: ProvedCircuit }[] = []
      const verified: CircuitId[] = []
      const port: ProvingPort = {
        ...underlying,
        async prove(circuit, inputs, hooks) {
          const proof = await underlying.prove(circuit, inputs, hooks)
          generated.push({ circuit, proof })
          return proof
        },
        async verify(circuit, proof) {
          const valid = await underlying.verify(circuit, proof)
          expect(valid, `${circuit} cryptographic verification`).toBe(true)
          verified.push(circuit)
          return valid
        },
      }
      try {
        const proof = await proveInvoice(body, fixture.headers, port)
        expect(proof.bodyDigest).toBe(createHash("sha256").update(body).digest("hex"))
        const whole = foldClaims(proof.leaves.map((leaf) => leaf.claim))
        expect(whole.byteLen).toBe(body.length)
        expect(whole.bodyDigest.map(BigInt)).toEqual(
          packDigest(createHash("sha256").update(body).digest()),
        )
        expect(proof.leaves.some((leaf) => leaf.claim.kind === KIND_BASE64)).toBe(true)
        const stream = proof.attachment!.stream
        const pages = proof.attachment!.pages
        expect(stream.proved, !stream.proved ? stream.refusal : "").toBe(true)
        expect(pages.proved, !pages.proved ? pages.refusal : "").toBe(true)
        if (!stream.proved || !pages.proved) throw new Error("A proof lane was refused")
        expect(streamOpen(stream.proof)).toEqual([])
        expect(pages.proof.open).toEqual([])
        expect(pages.proof.streamSeam).toBe(true)
        expect(pages.proof.figures).toBe(records.length)
        // The proof commits every figure; the existing scorer selects the smaller balance due.
        expect(pages.proof.largest).toBe("12000000")
        expect(pages.proof.largest).not.toBe(preflight.amount!.minor)
        expect(pages.proof.roots).toHaveLength(1)
        const pageRoot = pages.proof.roots[0]!
        expect(pageRoot.claim.candChainOut).toBe(candidateChain)
        expect(pageRoot.claim.senderCommit).toBe(payeeDomainHash(PROOF_INVOICE_DOMAIN))
        expect(finalizeDestination(pages.proof.dest)).toEqual({
          named: true,
          hash: ibanHash(preflight.destination!.value),
          via: "IBAN",
        })
        expect(generated.map((item) => item.circuit)).toEqual(verified)
        expect(new Set(verified)).toEqual(
          new Set(["leaf", "leafB64", "leafFinal", "inflate", "pageFigures"]),
        )

        const pageProof = generated.find((item) => item.circuit === "pageFigures")!.proof
        const claim = claimFromPublicInputs(pageProof.publicInputs)
        expect(claim.maxMinor).toBe(12000000n)
        expect(claim.candCount).toBe(6)
        expect(claim.dest[0]).toBe(ibanHash(PROOF_INVOICE_IBAN))
        // ABI slots are pinned by claimFromPublicInputs: candidate-chain, amount, and IBAN hash.
        for (const index of [11, 13, 14]) {
          const publicInputs = [...pageProof.publicInputs]
          publicInputs[index] = `0x${(BigInt(publicInputs[index]!) + 1n).toString(16)}`
          expect(await underlying.verify("pageFigures", { ...pageProof, publicInputs })).toBe(false)
        }
        const inflateProof = generated.find((item) => item.circuit === "inflate")!.proof
        // Existing deposit-capsule construction refuses the unavailable objects proof. These empty
        // arrays represent its absence; no objects claim, key, or witness is fabricated for the test.
        expect(() =>
          attachmentCapsules({
            inflate: inflateProof,
            roots: pages.proof.roots,
            objects: { publicInputs: [], proofFields: [] },
          }),
        ).toThrow("objects publishes 0 fields, not 2")
        expect(preflight.settlementAuthorized).toBe(false)

        const changedStream = [...inflateProof.publicInputs]
        changedStream[0] = `0x${(BigInt(changedStream[0]!) + 1n).toString(16)}`
        expect(
          await underlying.verify("inflate", { ...inflateProof, publicInputs: changedStream }),
        ).toBe(false)

        console.log(
          `Verified ${generated.length} synthetic lane proofs; all six candidate records and destination match preflight; maximum 120000.00 differs from selected balance 80000.00; four altered public claims rejected. Objects/xref/file binding and settlement remain outside this proof path.`,
        )
      } finally {
        await underlying.dispose()
      }
    },
    60 * 60_000,
  )
})
