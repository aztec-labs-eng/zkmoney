/** Real constituent proofs followed by the escrow's DKIM, file/page joins and fixed scorer. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Noir } from "@aztec/noir-noir_js"
import { binaryToBytes, canonicalizeBody, split, verifyMessage } from "@obsidion/mail-core"
import { describe, expect, it } from "vitest"
import { coveredPdfMessage } from "../e2e/message"
import { pdfInvoicePages } from "../e2e/pdf"
import { INVOICE, INVOICE_LINES } from "../e2e/invoice"
import { createNodePort } from "../tree/nodePort"
import { proveInvoice } from "../../src/prove/pipeline"
import { attachmentOpen, attachmentProofs } from "../../src/prove/attachment"
import { MAX_PAGE_ROOTS, PAGE_LEAF_FIELDS } from "../../src/prove/tree/witness"
import { INFLATE_CLAIM_FIELDS } from "../../src/prove/inflate/claim"
import { dkimWitnessFields } from "../../src/prove/tree/dkim"
import { assertSignedPdfMime } from "../../src/prove/tree/mimeAnchor"
import { pdfV3Capsules } from "../../src/prove/tree/pdfCapsules"
import { toField } from "../../src/prove/tree/field"
import { payeeDomainHash } from "../../src/prove/tree/sender"
import { payoutDestinationHash } from "../../src/pay/bridgeWebhook"
import { randomUUID } from "node:crypto"

const HARNESS = fileURLToPath(
  new URL(
    "../../../contracts/circuits/invoiceTree/pdf_finalize/target/invoice_pdf_finalize.json",
    import.meta.url,
  ),
)
// The local sandbox may have advanced its clock. A caller can pin the verifier's `now` to that
// chain without changing any attachment statement; DKIM expiry is still checked by finalization.
const verifierNow =
  process.env.PDF_E2E_NOW === undefined
    ? Math.floor(Date.now() / 1000)
    : Number(process.env.PDF_E2E_NOW)
if (!Number.isSafeInteger(verifierNow) || verifierNow < 0)
  throw new Error("PDF_E2E_NOW must be epoch seconds")
const runId = randomUUID()
const pad = (values: string[][], width: number) => [
  ...values,
  ...Array.from({ length: MAX_PAGE_ROOTS - values.length }, () =>
    Array.from({ length: width }, () => toField(0)),
  ),
]

describe("complete PDF v3 evidence", () => {
  it.each([1, 2])(
    "proves every byte and stream of a %i-page invoice and obtains the circuit's decision",
    async (pageCount) => {
      const pageLines =
        pageCount === 1
          ? [[...INVOICE_LINES, `Queries: ${INVOICE.from}`]]
          : [INVOICE_LINES.slice(0, 8), [...INVOICE_LINES.slice(8), `Queries: ${INVOICE.from}`]]
      const pdf = pdfInvoicePages(pageLines, 6000)
      const message = coveredPdfMessage(pdf, `pdf-v3-${pageCount}-${runId}`)
      const verification = await verifyMessage(message.raw, { lookupKey: message.lookupKey! })
      expect(verification.outcome).toBe("verified-and-aligned")
      assertSignedPdfMime(verification.preimage!.header, split(message.raw)!.headers)
      const body = binaryToBytes(canonicalizeBody(verification.signedBody!, "relaxed"))
      const port = await createNodePort({
        threads: Number(process.env.PROVE_THREADS ?? 32),
        log: console.log,
      })
      try {
        const proof = await proveInvoice(body, split(message.raw)!.headers, port, {
          onProgress: ({ done, total, stage }) =>
            console.log(`PDF ${pageCount}: ${done}/${total} ${stage}`),
        })
        expect(proof.format).toBe("pdf-bound-v3")
        expect(proof.boundBody!.leafCount).toBeGreaterThan(1)
        expect(proof.boundBody!.nodeCount).toBe(proof.boundBody!.leafCount - 1)
        expect(proof.boundBody!.root.claim.countOut).toBe(pdf.length)
        expect(attachmentOpen(proof.attachment!)).toEqual([])
        const attachment = attachmentProofs(proof.attachment!)!
        expect(attachment.streams).toHaveLength(pageCount)
        expect(attachment.roots).toHaveLength(pageCount)
        const extras = { dkim: await dkimWitnessFields(verification.preimage!), now: verifierNow }
        const inputs = {
          body: proof.boundBody!.root.publicInputs,
          streams: pad(
            attachment.streams!.map((stream) => stream.publicInputs),
            INFLATE_CLAIM_FIELDS,
          ),
          pages: pad(
            attachment.roots.map((page) => page.publicInputs),
            PAGE_LEAF_FIELDS,
          ),
          page_count: pageCount,
          objects: attachment.objects.publicInputs,
          dkim: extras.dkim,
          candidates: proof.attachmentCandidates!,
          now: extras.now,
        }
        // Keep already-verified constituent proofs when a finalization-only regression fails. The
        // SDK consumes only pdf-N.json below, never these pending diagnostic files.
        const outputDir = process.env.PDF_E2E_OUTPUT_DIR
        if (outputDir) {
          mkdirSync(outputDir, { recursive: true })
          writeFileSync(
            join(outputDir, `pdf-${pageCount}-pending.json`),
            JSON.stringify(
              {
                inputs,
                proof,
                raw: Buffer.from(message.raw).toString("base64"),
              },
              (_, value) => (typeof value === "bigint" ? value.toString() : value),
            ),
            { mode: 0o600 },
          )
        }
        const harness = new Noir(JSON.parse(readFileSync(HARNESS, "utf8")))
        const { returnValue } = await harness.execute(inputs as never)
        const fields = (returnValue as string[]).map(BigInt)
        expect(fields[0]).toBe(payeeDomainHash(INVOICE.domain))
        expect(fields[1]).toBe(INVOICE.totalMinor)
        expect(fields[2]).toBe(0x455552n)
        expect(fields[3]).toBe(0n)
        expect(fields[4]).not.toBe(0n)
        expect(fields[6]).toBe(BigInt(await payoutDestinationHash({ iban: INVOICE.iban })))

        // This alternative signature is valid and binds the identical body, but does not sign
        // Content-Type. The circuit must refuse it even when browser preflight is bypassed.
        const unsignedMime = coveredPdfMessage(pdf, `unsigned-mime-${pageCount}-${runId}`, false)
        const unsignedVerification = await verifyMessage(unsignedMime.raw, {
          lookupKey: unsignedMime.lookupKey!,
        })
        expect(unsignedVerification.outcome).toBe("verified-and-aligned")
        await expect(
          harness.execute({
            ...inputs,
            dkim: await dkimWitnessFields(unsignedVerification.preimage!),
          } as never),
        ).rejects.toThrow("PDF Content-Type is not signed")

        const swapped = [...attachment.objects.publicInputs]
        swapped[2] = toField(BigInt(swapped[2]!) + 1n)
        expect(
          await port.verify("objects", {
            publicInputs: swapped,
            proofFields: attachment.objects.proofFields,
            executeMs: 0,
            proveMs: 0,
          }),
        ).toBe(false)
        await expect(harness.execute({ ...inputs, objects: swapped } as never)).rejects.toThrow(
          "objects walked another attachment",
        )
        if (pageCount === 2) {
          await expect(harness.execute({ ...inputs, page_count: 1 } as never)).rejects.toThrow(
            "PDF streams or pages differ from the file",
          )
          const wrongStreams = inputs.streams.map((stream) => [...stream])
          wrongStreams[1]![1] = toField(0)
          await expect(
            harness.execute({ ...inputs, streams: wrongStreams } as never),
          ).rejects.toThrow("PDF streams or pages differ from the file")
        }

        const changedCandidates = [...inputs.candidates]
        changedCandidates.fill(toField(0))
        await expect(
          harness.execute({ ...inputs, candidates: changedCandidates } as never),
        ).rejects.toThrow()

        if (outputDir) {
          mkdirSync(outputDir, { recursive: true })
          const invoice = {
            format: "pdf-bound-v3",
            now: extras.now,
            leafCount: proof.boundBody!.leafCount,
            pageRootCount: pageCount,
            dkim: extras.dkim,
            candidates: proof.attachmentCandidates!,
            capsules: pdfV3Capsules(proof.boundBody!, attachment, proof.attachmentKeys!),
          }
          writeFileSync(
            join(outputDir, `pdf-${pageCount}.json`),
            JSON.stringify(
              {
                invoice,
                claim: fields.map(String),
                raw: Buffer.from(message.raw).toString("base64"),
                proof,
              },
              (_, value) => (typeof value === "bigint" ? value.toString() : value),
            ),
            { mode: 0o600 },
          )
        }
      } finally {
        await port.dispose()
      }
    },
    3_600_000,
  )
})
