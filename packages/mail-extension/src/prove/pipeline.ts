/**
 * One invoice, proved: the body leaves with the attachment's decoded window, then the stream and
 * page lanes over the PDF. The proving document runs this in the browser and
 * `@obsidion/invoice-prover` runs it in Node; the port is the only thing that differs.
 *
 * The leaves are a whole proof on their own. A PDF the reader cannot follow costs the attachment
 * lanes, which are recorded as refused rather than failing the invoice.
 */

import { pdfParts } from "../invoice/total"
import { planStreams, provePages, proveStream, type AttachmentProof } from "./attachment"
import { STAGES, type ProveStage } from "./offscreen/protocol"
import { proveLeaves, type LeafKeys, type LeafStep } from "./tree/orchestrate"
import { planLeaves } from "./tree/plan"
import type { ProvingPort } from "./tree/port"
import type { LeafProof } from "./tree/witness"

/** What the escrow's deposit takes, as the leaves and lanes published it. */
export interface InvoiceProof {
  /** SHA-256 of the signed body, hex. Held against the signature's `bh=`. */
  bodyDigest: string
  bytes: number
  leaves: LeafProof[]
  keys: LeafKeys
  timings: Omit<LeafStep, "claim">[]
  totalMs: number
  provedAt: number
  /** The attachment lanes, where the body carries a PDF. */
  attachment: AttachmentProof | null
}

export interface InvoiceProgress {
  /** Leaves finished, out of the plan. */
  done: number
  total: number
  stage: ProveStage
}

export interface InvoiceProofOptions {
  onProgress?: (progress: InvoiceProgress) => void
}

/** How many leaves the body takes, known before any proves. */
export const leafCount = (body: Uint8Array): number => planLeaves(body).chunks.length

export async function proveInvoice(
  body: Uint8Array,
  headers: string,
  port: ProvingPort,
  options: InvoiceProofOptions = {},
): Promise<InvoiceProof> {
  const plan = planLeaves(body)
  const total = plan.chunks.length
  const report = (done: number, stage: ProveStage) => options.onProgress?.({ done, total, stage })

  // The attachment's stream is located before the leaves run: the base64 leaf holding it publishes
  // the decoded window the inflate proof is then held to.
  const pdf = pdfParts(headers, latin1(body))[0] ?? null
  const streams = pdf ? await planStreams(body, plan, pdf).catch(() => null) : null
  const leaves = await proveLeaves(body, port, {
    ...(streams ? { decoded: streams.decoded } : {}),
    onProgress: (p) => report(p.done, p.done === total ? STAGES.closing : STAGES.proving),
  })

  let attachment: AttachmentProof | null = null
  if (pdf && !streams) {
    const refusal = "the reader could not follow the PDF's content streams"
    attachment = { stream: { proved: false, refusal }, pages: { proved: false, refusal } }
  }
  if (pdf && streams) {
    const claims = leaves.leaves.map((leaf) => leaf.claim)
    report(total, STAGES.stream)
    const stream = await proveStream(port, streams, claims).catch(refused)
    report(total, STAGES.pages)
    const pages = await provePages(port, pdf, stream.proved ? stream.proof.claim : null)
      .then((proof) => ({ proved: true as const, proof }))
      .catch(refused)
    attachment = { stream, pages }
  }

  return {
    bodyDigest: hex(leaves.bodyDigest),
    bytes: body.length,
    leaves: leaves.leaves,
    keys: leaves.keys,
    timings: leaves.timings.map(({ claim: _claim, ...step }) => step),
    totalMs: leaves.totalMs,
    provedAt: Date.now(),
    attachment,
  }
}

const refused = (error: unknown) => ({
  proved: false as const,
  refusal: error instanceof Error ? error.message : String(error),
})

/** The body as the MIME reader takes it: one char per byte. */
function latin1(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return out
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
