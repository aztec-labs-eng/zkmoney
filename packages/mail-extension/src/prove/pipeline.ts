/** The local proving pipeline. PDF evidence enters settlement only through the complete v3 binding. */
import {
  type PagePlan,
  planPages,
  planBoundStreams,
  provePages,
  proveStreams,
  attachmentOpen,
  type AttachmentProof,
} from "./attachment"
import { planObjects } from "./objects/plan"
import { objectsNodes, proveObjects } from "./objects/prove"
import { fileFlush } from "./objects/state"
import { STAGES, type ProveStage } from "./offscreen/protocol"
import { proveLeaves, type LeafKeys, type LeafStep } from "./tree/orchestrate"
import { planLeaves } from "./tree/plan"
import { pdfEnvelope, pdfPayload } from "./tree/payload"
import { planBoundLeaves, proveBoundBody } from "./tree/boundOrchestrate"
import type { BoundBodyProof } from "./tree/bound"
import type { ProvingPort } from "./tree/port"
import { senderDomainOf } from "./tree/sender"
import { flattenCandidates } from "./tree/candidates"
import { MAX_PAGE_ROOTS, type AttachmentKeys, type LeafProof } from "./tree/witness"

export interface InvoiceProof {
  bodyDigest: string
  bytes: number
  /** Kept for local inspection; PDF v3 settlement consumes only boundBody.root. */
  leaves: LeafProof[]
  keys: LeafKeys
  timings: Omit<LeafStep, "claim">[]
  totalMs: number
  provedAt: number
  attachment: AttachmentProof | null
  attachmentKeys?: AttachmentKeys
  attachmentCandidates?: string[]
  format?: "pdf-bound-v3"
  boundBody?: BoundBodyProof
}
export interface InvoiceProgress {
  done: number
  total: number
  stage: ProveStage
}
export interface InvoiceProofOptions {
  onProgress?: (progress: InvoiceProgress) => void
  concurrency?: number
}
export const leafCount = (body: Uint8Array): number => planLeaves(body).chunks.length

export async function proveInvoice(
  body: Uint8Array,
  headers: string,
  port: ProvingPort,
  options: InvoiceProofOptions = {},
): Promise<InvoiceProof> {
  const started = Date.now()
  const concurrency = Math.max(1, options.concurrency ?? 1)
  const senderDomain = senderDomainOf(headers) ?? undefined
  const payload = pdfPayload(headers, body)
  if (!payload) {
    const leaves = await proveLeaves(body, port, {
      senderDomain,
      concurrency,
      onProgress: ({ done, total }) => options.onProgress?.({ done, total, stage: STAGES.proving }),
    })
    return {
      bodyDigest: hex(leaves.bodyDigest),
      bytes: body.length,
      leaves: leaves.leaves,
      keys: leaves.keys,
      timings: leaves.timings.map(({ claim: _claim, ...step }) => step),
      totalMs: Date.now() - started,
      provedAt: Date.now(),
      attachment: null,
    }
  }

  // Every plan must cover the same complete PDF before any expensive proving starts.
  pdfEnvelope(body, payload)
  const plan = planBoundLeaves(body, payload)
  const [streams, pages, objects] = await Promise.all([
    planBoundStreams(payload.bytes),
    planPages(payload.bytes, senderDomain),
    planObjects(payload.bytes),
  ])
  if (streams.problems.length || pages.open.length)
    throw new Error([...streams.problems, ...pages.open].join("; "))
  if (!pages.pages.length || pages.pages.length > MAX_PAGE_ROOTS)
    throw new Error(`the PDF proof supports one to ${MAX_PAGE_ROOTS} pages`)
  if (
    streams.located.length !== pages.pages.length ||
    streams.located.some(({ stream }, i) => stream.page !== i || stream.part !== 0)
  )
    throw new Error("every PDF page must have exactly one authenticated content stream")
  const candidates = flattenCandidates(
    pages.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates)),
  )
  const total =
    2 * plan.chunks.length -
    1 +
    streams.located.length +
    2 * pages.leafCount -
    pages.pages.length +
    objects.leaves.length +
    objectsNodes(objects.leaves.length) +
    1
  let done = 0
  const finished = (stage: ProveStage) =>
    options.onProgress?.({ done: ++done, total, stage: done === total ? STAGES.closing : stage })

  // One lane at a time in a browser, reusing the port's CRS and worker pool across proofs.
  const bound = await proveBoundBody(body, payload, port, {
    senderDomain,
    onProof: () => finished(STAGES.proving),
  })
  const streamProofs = await proveStreams(port, streams, {
    concurrency,
    onStream: () => finished(STAGES.stream),
  })
  if (!streamProofs.proved) throw new Error(streamProofs.refusal)
  const pageProof = await provePages(port, pages, streamProofs.proofs, {
    concurrency,
    rootBudget: pages.pages.length,
    onLeaf: () => finished(STAGES.pages),
    onNode: () => finished(STAGES.pages),
  })
  const objectProof = await proveObjects(port, objects, {
    concurrency,
    onProof: () => finished(STAGES.pages),
  })
  const firstStream = streamProofs.proofs[0]!
  const attachment: AttachmentProof = {
    streams: streamProofs,
    stream: { proved: true, proof: firstStream },
    pages: { proved: true, proof: pageProof },
    objects: { proved: true, proof: objectProof },
  }
  const open = attachmentOpen(attachment)
  const claim = bound.body.root.claim
  const fileCommit = fileFlush(BigInt(claim.stateOut), {
    value: BigInt(claim.carryOut.value),
    len: claim.carryOut.len,
  })
  if (
    fileCommit !== BigInt(objectProof.publicInputs[2]!) ||
    claim.countOut !== Number(BigInt(objectProof.publicInputs[3]!))
  )
    open.push("the objects proof is not over the PDF decoded from the signed body")
  if (open.length) throw new Error(open.join("; "))
  return {
    bodyDigest: hex(bound.bodyDigest),
    bytes: body.length,
    leaves: bound.leaves,
    keys: bound.keys,
    timings: bound.timings.map(({ claim: _claim, ...step }) => step),
    totalMs: Date.now() - started,
    provedAt: Date.now(),
    attachment,
    attachmentKeys: await readAttachmentKeys(port),
    attachmentCandidates: candidates,
    format: "pdf-bound-v3",
    boundBody: bound.body,
  }
}

export async function readAttachmentKeys(port: ProvingPort): Promise<AttachmentKeys> {
  const [inflate, page, objects, node] = await Promise.all([
    port.vk("inflate"),
    port.vk("pageFigures"),
    port.vk("objects"),
    port.vk("pageNode"),
  ])
  return { inflate, page, objects, node }
}
const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
