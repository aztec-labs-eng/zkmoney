/**
 * One invoice, proved: the body leaves with the attachment's decoded window, then the stream, page
 * and objects lanes over the PDF. The proving document runs this in the browser and
 * `@obsidion/invoice-prover` runs it in Node; the port is the only thing that differs.
 *
 * The leaves are a whole proof on their own. A PDF the reader cannot follow costs the attachment
 * lanes, which are recorded as refused rather than failing the invoice.
 */

import { pdfParts } from "../invoice/total"
import { type PagePlan, planPages, planStreams, provePages, proveStream, type AttachmentProof } from "./attachment"
import { planObjects, type ObjectsPlan } from "./objects/plan"
import { objectsNodes, proveObjects } from "./objects/prove"
import { STAGES, type ProveStage } from "./offscreen/protocol"
import { proveLeaves, type LeafKeys, type LeafStep } from "./tree/orchestrate"
import { planLeaves } from "./tree/plan"
import type { ProvingPort } from "./tree/port"
import { senderDomainOf } from "./tree/sender"
import { flattenCandidates } from "./tree/candidates"
import type { AttachmentKeys, LeafProof } from "./tree/witness"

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
  attachmentKeys?: AttachmentKeys
  /** The PDF pages' candidate records, as the escrow scorer replays them. */
  attachmentCandidates?: string[]
}

export interface InvoiceProgress {
  /** Proofs finished, out of every proof the plan needs: the leaves, the stream, the page leaves,
   *  and the objects walk's leaves, nodes and root. */
  done: number
  total: number
  stage: ProveStage
}

export interface InvoiceProofOptions {
  onProgress?: (progress: InvoiceProgress) => void
  /**
   * Proofs the port takes at once. One, the browser's, proves the leaves, then the stream, then
   * the pages. Above one the three lanes run together: the page leaves and the stream depend only
   * on their plans, and the leaves chain off each other's solved witnesses.
   */
  concurrency?: number
}

/** How many leaves the body takes, known before any proves. */
export const leafCount = (body: Uint8Array): number => planLeaves(body).chunks.length

export async function proveInvoice(
  body: Uint8Array,
  headers: string,
  port: ProvingPort,
  options: InvoiceProofOptions = {},
): Promise<InvoiceProof> {
  const concurrency = Math.max(1, options.concurrency ?? 1)
  const plan = planLeaves(body)
  // The From domain the escrow binds: a leaf or a page that prints it after an '@' points at it.
  const senderDomain = senderDomainOf(headers) ?? undefined

  // Everything is planned before anything proves: the attachment's stream is located so the base64
  // leaf holding it publishes the decoded window the inflate proof is then held to, and the page
  // leaves are laid out so the count of proofs is known up front.
  const pdf = pdfParts(headers, latin1(body))[0] ?? null
  const streams = pdf ? await planStreams(body, plan, pdf).catch(() => null) : null
  let pages: PagePlan | null = null
  let pagesRefusal: string | null = null
  let objects: ObjectsPlan | null = null
  let objectsRefusal: string | null = null
  if (pdf && streams) {
    try {
      pages = await planPages(pdf, senderDomain)
    } catch (error) {
      pagesRefusal = text(error)
    }
    try {
      objects = await planObjects(pdf)
    } catch (error) {
      objectsRefusal = text(error)
    }
  }
  const objectsProofs = objects ? objects.leaves.length + objectsNodes(objects.leaves.length) + 1 : 0

  const total = plan.chunks.length + (streams ? 1 : 0) + (pages?.leafCount ?? 0) + objectsProofs
  let done = 0
  const report = (stage: ProveStage) => options.onProgress?.({ done, total, stage })
  const finished = (stage: ProveStage) => {
    done++
    report(done === total ? STAGES.closing : stage)
  }

  // The lanes share `concurrency` above one, and the pool behind the port sizes the rest.
  const leavesRun = proveLeaves(body, port, {
    ...(streams ? { decoded: streams.decoded } : {}),
    ...(senderDomain ? { senderDomain } : {}),
    concurrency,
    onProgress: () => finished(STAGES.proving),
  })
  const claims = leavesRun.then((report) => report.leaves.map((leaf) => leaf.claim))
  claims.catch(() => undefined)

  let attachment: AttachmentProof | null = null
  if (pdf && !streams) {
    const refusal = "the reader could not follow the PDF's content streams"
    attachment = {
      stream: { proved: false, refusal },
      pages: { proved: false, refusal },
      objects: { proved: false, refusal },
    }
  }
  const objectsRun = (width: number, stage: ProveStage) =>
    objects
      ? proveObjects(port, objects, { concurrency: width, onProof: () => finished(stage) })
          .then(proved)
          .catch(refused)
      : Promise.resolve(refused(new Error(objectsRefusal ?? "the objects walk was not planned")))

  let leaves: Awaited<typeof leavesRun>
  if (pdf && streams) {
    if (concurrency === 1) {
      leaves = await leavesRun
      report(STAGES.stream)
      const stream = await proveStream(port, streams, await claims).catch(refused)
      finished(STAGES.stream)
      const pageProofs = pages
        ? provePages(port, pages, stream.proved ? stream.proof.claim : null, {
            onLeaf: () => finished(STAGES.pages),
          })
        : Promise.reject(new Error(pagesRefusal ?? "the pages were not planned"))
      report(STAGES.pages)
      const pagesProved = await pageProofs.then(proved).catch(refused)
      attachment = { stream, pages: pagesProved, objects: await objectsRun(1, STAGES.pages) }
    } else {
      const streamRun = proveStream(port, streams, claims)
        .catch(refused)
        .then((stream) => {
          finished(STAGES.proving)
          return stream
        })
      const streamClaim = streamRun.then((s) => (s.proved ? s.proof.claim : null))
      const pageProofs = pages
        ? provePages(port, pages, streamClaim, {
            concurrency,
            onLeaf: () => finished(STAGES.proving),
          })
        : Promise.reject(new Error(pagesRefusal ?? "the pages were not planned"))
      const settled = await Promise.allSettled([
        leavesRun,
        streamRun,
        pageProofs.then(proved).catch(refused),
        objectsRun(concurrency, STAGES.proving),
      ])
      if (settled[0].status === "rejected") throw settled[0].reason
      leaves = settled[0].value
      attachment = {
        stream: settled[1].status === "fulfilled" ? settled[1].value : refused(settled[1].reason),
        pages: settled[2].status === "fulfilled" ? settled[2].value : refused(settled[2].reason),
        objects: settled[3].status === "fulfilled" ? settled[3].value : refused(settled[3].reason),
      }
    }
  } else {
    leaves = await leavesRun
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
    ...(attachment ? { attachmentKeys: await readAttachmentKeys(port) } : {}),
    ...(pages
      ? {
          attachmentCandidates: flattenCandidates(
            pages.pages.flatMap((page) => page.leaves.flatMap((leaf) => leaf.candidates)),
          ),
        }
      : {}),
  }
}

/** Keep the keys beside the PDF proofs so handing off does not recompute them. */
export async function readAttachmentKeys(port: ProvingPort): Promise<AttachmentKeys> {
  const [inflate, page, objects, node] = await Promise.all([
    port.vk("inflate"),
    port.vk("pageFigures"),
    port.vk("objects"),
    port.vk("pageNode"),
  ])
  return { inflate, page, objects, node }
}

const proved = <T>(proof: T) => ({ proved: true as const, proof })

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const refused = (error: unknown) => ({ proved: false as const, refusal: text(error) })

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
