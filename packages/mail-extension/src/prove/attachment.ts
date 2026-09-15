/**
 * The attachment lanes over a signed body's PDF: the content stream proved inflated, the page leaves
 * proved over its plaintext, and the objects walk proved over the file, each held to the others.
 *
 * Four seams, `invoice_escrow::attachment::join_attachment`'s: the base64 leaf publishes
 * `decoded_commit` over the window holding the stream, the inflate proof publishes the same value
 * over the compressed bytes it walked and `content_commit` over the plaintext, the first page's last
 * leaf leaves its content sponge exactly there, and the objects root publishes the font table every
 * root read through and the fold over every page. The pay page and the e2e harness run these same
 * steps; only the reporting differs.
 */

import { expandObjectStreams, parsePdfObjects } from "../invoice/pdfObjects"
import { toField } from "./tree/field"
import { proveChain } from "./inflate/chain"
import type { InflateClaim } from "./inflate/claim"
import { parseDeflate } from "./inflate/parse"
import { contentStreams, type ContentStream } from "./inflate/span"
import { scanPage } from "./page/figures"
import { buildFontTable, type FontTable } from "./page/font"
import { pageContentBytes, pdfPages } from "./page/pdf"
import {
  foldClaims,
  foldFailure,
  levelsToFit,
  mergePackedDest,
  nodeInputs,
  type PageRoot,
} from "./page/fold"
import {
  claimFromPublicInputs,
  joinFailure,
  pageLeafInputs,
  planPageLeaves,
  type PageLeafClaim,
  type PageLeafWitness,
} from "./page/witness"
import type { DestState, RangeClaim } from "./tree/claim"
import { CAND_CHAIN_SEED } from "./tree/constants"
import { locateDecoded, type DecodedWindow } from "./tree/decoded"
import type { LeafPlan } from "./tree/plan"
import type { ProvingPort } from "./tree/port"
import { type AttachmentProofs, MAX_PAGE_ROOTS } from "./tree/witness"
import { limiter } from "./limiter"
import type { ObjectsProof } from "./objects/prove"
import { pagesFold } from "./objects/state"

export { limiter }

export interface LocatedStream {
  stream: ContentStream
  at: DecodedWindow | { file: true }
}

export interface StreamPlan {
  located: LocatedStream[]
  /** What the reader could not follow in the PDF. */
  problems: string[]
  /** The one window per body the base64 leaf publishes, by chunk index. `fold` refuses a second. */
  decoded: Map<number, { offset: number; len: number }>
}

/** Where the PDF's content streams sit in the body, and which chunk's leaf can publish one. */
export async function planStreams(
  body: Uint8Array,
  plan: LeafPlan,
  pdf: Uint8Array,
): Promise<StreamPlan> {
  const streams = await contentStreams(pdf)
  const located = streams.streams.map((stream) => ({
    stream,
    at: locateDecoded(body, plan, stream.span.offset, stream.span.len),
  }))
  const decoded = new Map<number, { offset: number; len: number }>()
  for (const { at } of located) {
    if ("chunk" in at && decoded.size === 0) {
      decoded.set(at.chunk.index, { offset: at.decodedOffset, len: at.decodedLen })
    }
  }
  return { located, problems: streams.problems, decoded }
}

/** V2 streams are joined to authenticated file offsets, independent of body chunk boundaries. */
export async function planBoundStreams(pdf: Uint8Array): Promise<StreamPlan> {
  const streams = await contentStreams(pdf)
  return {
    located: streams.streams.map((stream) => ({ stream, at: { file: true as const } })),
    problems: streams.problems,
    decoded: new Map(),
  }
}

export interface StreamProof {
  /** V2 proves compressed bytes through the objects file; older streams joined one body window. */
  binding?: "file"
  page: number
  compressedLen: number
  inflatedLen: number
  tokens: number
  /** Links the stream was walked in; each verified the one before. */
  links: number
  claim: InflateClaim
  /** The chain's last link, as the escrow's inflate slot takes it. */
  lane: { publicInputs: string[]; proofFields: string[] }
  /** Each seam by name, true where it closes. */
  seams: { verifies: boolean; decodedBytes: boolean; window: boolean; closed: boolean }
  ms: number
}

export type StreamOutcome =
  | { proved: true; proof: StreamProof }
  | { proved: false; refusal: string }

/** The seams of a stream proof that did not close, in the words the harness prints. */
export function streamOpen(proof: StreamProof): string[] {
  const names: [keyof StreamProof["seams"], string][] = [
    ["verifies", "the inflate proof verifies"],
    ["decodedBytes", "the leaf's decoded_commit is the proof's compressed_commit"],
    ["window", "the proof names the leaf's window"],
    ["closed", "the walk consumed the whole stream"],
  ]
  return names
    .filter(([key]) => !(proof.binding === "file" && key === "decodedBytes") && !proof.seams[key])
    .map(([, name]) => name)
}

/**
 * Proves the first located stream inflated and holds it to the leaf that decoded its window. The
 * leaf claims may still be proving: the proof needs none of them, only the seams do.
 */
export async function proveStream(
  port: ProvingPort,
  streams: StreamPlan,
  leaves: readonly RangeClaim[] | Promise<readonly RangeClaim[]>,
): Promise<StreamOutcome> {
  const found = streams.located.find((l) => "chunk" in l.at)
  if (!found || !("chunk" in found.at)) {
    const why = streams.located
      .map((l) => ("refusal" in l.at ? l.at.refusal : ""))
      .filter(Boolean)
      .join("; ")
    return { proved: false, refusal: why || "the PDF has no Flate content stream to prove" }
  }
  const { stream, at } = found
  const trace = parseDeflate(stream.bytes)
  const chain = await proveChain(port, trace, { offset: at.decodedOffset, len: at.decodedLen })
  const { claim } = chain
  const leaf = (await leaves)[at.chunk.index]!
  const same = (a: string, b: string) => BigInt(a) === BigInt(b)
  return {
    proved: true,
    proof: {
      page: stream.page,
      compressedLen: stream.span.len,
      inflatedLen: trace.output.length,
      tokens: trace.tokens.length,
      links: chain.links.length,
      claim,
      lane: { publicInputs: chain.lane.publicInputs, proofFields: chain.lane.proofFields },
      seams: {
        verifies: chain.verifies,
        decodedBytes: same(claim.compressedCommit, leaf.decodedCommit),
        window:
          claim.compressedOffset === leaf.decodedOffset && claim.compressedLen === leaf.decodedLen,
        closed: claim.closed,
      },
      ms: chain.ms,
    },
  }
}

/** An authenticated stream for every page; span offsets are absolute file offsets. */
export interface PageStreamProof extends StreamProof {
  part: number
}
export type StreamsOutcome =
  | { proved: true; proofs: PageStreamProof[] }
  | { proved: false; refusal: string }

/** Prove each page's stream independently; the objects root authenticates its compressed bytes. */
export async function proveStreams(
  port: ProvingPort,
  source: StreamPlan,
  options: { concurrency?: number; onStream?: (proof: PageStreamProof) => void } = {},
): Promise<StreamsOutcome> {
  if (source.problems.length) return { proved: false, refusal: source.problems.join("; ") }
  if (source.located.length === 0)
    return { proved: false, refusal: "the PDF has no content streams" }
  const seen = new Set<number>()
  for (const { stream } of source.located) {
    if (stream.part !== 0 || seen.has(stream.page)) {
      return {
        proved: false,
        refusal: `page ${stream.page} has multiple content streams; the bound page circuit requires one`,
      }
    }
    if (stream.page !== seen.size)
      return { proved: false, refusal: "the PDF is missing a page's content stream" }
    seen.add(stream.page)
  }
  const limit = limiter(options.concurrency ?? 1)
  const proofs = await Promise.all(
    source.located.map(({ stream }) =>
      limit(async () => {
        const trace = parseDeflate(stream.bytes)
        const chain = await proveChain(port, trace, stream.span)
        const { claim, lane, verifies } = chain
        const proof: PageStreamProof = {
          binding: "file",
          page: stream.page,
          part: stream.part,
          compressedLen: stream.span.len,
          inflatedLen: trace.output.length,
          tokens: trace.tokens.length,
          links: chain.links.length,
          claim,
          lane: { publicInputs: lane.publicInputs, proofFields: lane.proofFields },
          seams: {
            verifies,
            decodedBytes: false,
            window:
              claim.compressedOffset === stream.span.offset &&
              claim.compressedLen === stream.span.len,
            closed: claim.closed,
          },
          ms: chain.ms,
        }
        if (!verifies || !proof.seams.window || !claim.closed)
          throw new Error(`page ${stream.page}'s inflate proof did not close`)
        options.onStream?.(proof)
        return proof
      }),
    ),
  )
  return { proved: true, proofs }
}

export interface PageLeafNote {
  page: number
  leaf: number
  candCount: number
  unmapped: number
  executeMs: number
  proveMs: number
}

export interface PageNote {
  index: number
  contentBytes: number
  leaves: number
  fonts: number
}

export interface PageNodeNote {
  page: number
  level: number
  /** Leaves the node covers, first and count. */
  leaf: number
  leaves: number
  executeMs: number
  proveMs: number
}

export interface PagesOptions {
  onPage?: (note: PageNote) => void
  onLeaf?: (note: PageLeafNote) => void
  onNode?: (note: PageNodeNote) => void
  /** Page leaves or nodes the port takes at once. They are independent once planned; the seams are checked in order. */
  concurrency?: number
  /**
   * Page roots the transaction has room for: `MAX_PAGE_ROOTS` at most, fewer when the body's leaves
   * take more of the ECCVM's nineteen verifications. The leaves are folded pairwise, level by
   * level, until the roots fit.
   */
  rootBudget?: number
}

export interface PagesProof {
  leafCount: number
  /** The roots the escrow verifies, in attachment order, and the node proofs it took to reach them. */
  roots: PageRoot[]
  nodeCount: number
  levels: number
  budget: number
  figures: number
  /** Minor units, decimal. */
  largest: string
  /** The account the page leaves read, in the leaves' own state. */
  dest: DestState
  /** The first root's non-zero `senderCommit`, as a field: a domain a page draws after an '@'. */
  senderCommit: string
  /** The union of every root's mask: the currencies the pages name. Absent on older saved proofs. */
  currencyMask?: number
  /** Every page closes at the content commitment its authenticated inflate proof publishes. */
  streamSeam: boolean
  /** Seams that did not close. Empty means every leaf chains and the first page read the stream. */
  open: string[]
  ms: number
}

export interface PlannedPage {
  index: number
  contentBytes: number
  table: FontTable
  leaves: PageLeafWitness[]
  /** The candidate chain this page's first leaf was planned from: the previous page's planned out. */
  candChainIn: bigint
}

/** Every page's leaves, with every chain value each needs, before any proof is made. */
export interface PagePlan {
  pages: PlannedPage[]
  leafCount: number
  /** Pages the reader could not follow. */
  open: string[]
}

/**
 * Plans every page's leaves in chain. Across pages the chain runs on the plan's own replay of the
 * candidate records; the proved claim is held to it afterwards, as each leaf is held to its plan
 * within a page.
 */
export async function planPages(pdf: Uint8Array, senderDomain?: string): Promise<PagePlan> {
  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)
  const pages = pdfPages(document)
  let chain = CAND_CHAIN_SEED
  const open: string[] = []
  const planned: PlannedPage[] = []
  for (const [index, page] of pages.entries()) {
    const content = await pageContentBytes(document, page)
    if (content === null) {
      open.push(`page ${index} has no content stream the reader can inflate`)
      continue
    }
    const table = await buildFontTable(document, page)
    const leaves = planPageLeaves(scanPage(content, table), index, chain, senderDomain)
    planned.push({ index, contentBytes: content.length, table, leaves, candChainIn: chain })
    const last = leaves[leaves.length - 1]
    if (last) chain = last.candChainOut
  }
  return { pages: planned, leafCount: planned.reduce((n, p) => n + p.leaves.length, 0), open }
}

/**
 * Proves every page's leaves in chain, folds each page's leaves pairwise until the roots fit the
 * budget, and holds the first page to the inflate proof's plaintext.
 */
export async function provePages(
  port: ProvingPort,
  source: Uint8Array | PagePlan,
  stream:
    | InflateClaim
    | readonly { page: number; claim: InflateClaim }[]
    | null
    | Promise<InflateClaim | readonly { page: number; claim: InflateClaim }[] | null>,
  options: PagesOptions = {},
): Promise<PagesProof> {
  const plan = source instanceof Uint8Array ? await planPages(source) : source
  const open = [...plan.open]
  let figures = 0
  let largest = 0n
  let firstPageContent: bigint | null = null
  const pageContents = new Map<number, bigint>()
  let leafCount = 0
  let dest: bigint[] = [0n, 0n, 0n, 0n, 0n, 0n]
  let senderCommit = 0n
  let currencyMask = 0
  const started = Date.now()

  const [pageKey, nodeKey] = await Promise.all([port.vk("pageFigures"), port.vk("pageNode")])
  const keys = { pageVkHash: BigInt(pageKey.hash), nodeVkHash: BigInt(nodeKey.hash) }

  const limit = limiter(options.concurrency ?? 1)
  const launched = plan.pages.map((page) => {
    options.onPage?.({
      index: page.index,
      contentBytes: page.contentBytes,
      leaves: page.leaves.length,
      fonts: page.table.fonts.length,
    })
    return page.leaves.map((leaf) => {
      const pending = limit(async () => {
        const proof = await port.prove("pageFigures", pageLeafInputs(leaf, page.table, keys))
        const verified = await port.verify("pageFigures", proof)
        return { proof, verified }
      })
      // Awaited in leaf order below, which is where a rejection is reported.
      pending.catch(() => undefined)
      return pending
    })
  })

  // Per page, the roots so far: every leaf, before any fold.
  const pageRoots: PageRoot[][] = []
  let chain: bigint | null = null
  for (const [at, page] of plan.pages.entries()) {
    const index = page.index
    if (chain !== null && chain !== page.candChainIn) {
      open.push(`page ${index} was planned from a candidate chain the previous page did not reach`)
    }
    const roots: PageRoot[] = []
    let prev: PageLeafClaim | null = null
    for (const pending of launched[at]!) {
      const { proof, verified } = await pending
      const claim = claimFromPublicInputs(proof.publicInputs)
      leafCount++
      options.onLeaf?.({
        page: index,
        leaf: claim.leafIndex,
        candCount: claim.candCount,
        unmapped: claim.unmapped,
        executeMs: proof.executeMs,
        proveMs: proof.proveMs,
      })
      if (!verified) open.push(`page ${index} leaf ${claim.leafIndex} does not verify`)
      const failure = joinFailure(prev, claim)
      if (failure) open.push(`page ${index} leaf ${claim.leafIndex}: ${failure}`)
      figures += claim.candCount
      if (claim.maxMinor > largest) largest = claim.maxMinor
      dest = mergePackedDest(dest, claim.dest)
      if (senderCommit === 0n) senderCommit = claim.senderCommit
      currencyMask |= claim.currencyMask
      roots.push({
        claim,
        publicInputs: proof.publicInputs,
        proofFields: proof.proofFields,
        isNode: false,
      })
      prev = claim
    }
    if (prev && !prev.last) open.push(`page ${index}'s leaves do not reach its last`)
    if (index === 0 && prev) firstPageContent = prev.contentStateOut
    if (prev) pageContents.set(index, prev.contentStateOut)
    if (prev) chain = prev.candChainOut
    pageRoots.push(roots)
  }

  // Fold each page's roots pairwise, one level at a time, until the whole set fits the budget. A
  // page with more roots than the budget allows at one root a page cannot fit, and is folded to one
  // root anyway so what is reported is the shape the escrow would see.
  const budget = Math.min(options.rootBudget ?? MAX_PAGE_ROOTS, MAX_PAGE_ROOTS)
  const counts = pageRoots.map((r) => r.length)
  const fit = levelsToFit(counts, budget)
  const levels = fit ?? Math.ceil(Math.log2(Math.max(1, ...counts)))
  if (fit === null) open.push(`${counts.length} pages; the escrow verifies ${budget} page roots`)
  let nodeCount = 0
  for (let level = 1; level <= levels; level++) {
    const next = await Promise.all(
      pageRoots.map(async (roots, at) => {
        const page = plan.pages[at]!.index
        const pairs: (PageRoot | Promise<PageRoot>)[] = []
        for (let i = 0; i + 1 < roots.length; i += 2) {
          const left = roots[i]!
          const right = roots[i + 1]!
          const failure = foldFailure(left.claim, right.claim)
          if (failure) {
            open.push(
              `page ${page} level ${level} join at leaf ${right.claim.leafIndex}: ${failure}`,
            )
            pairs.push(left, right)
            continue
          }
          const expected = foldClaims(left.claim, right.claim)
          pairs.push(
            limit(async () => {
              const proof = await port.prove("pageNode", nodeInputs(left, right, pageKey, nodeKey))
              const verified = await port.verify("pageNode", proof)
              const claim = claimFromPublicInputs(proof.publicInputs)
              nodeCount++
              options.onNode?.({
                page,
                level,
                leaf: expected.leafIndex,
                leaves: right.claim.leafIndex + 1 - left.claim.leafIndex,
                executeMs: proof.executeMs,
                proveMs: proof.proveMs,
              })
              if (!verified)
                open.push(
                  `page ${page} level ${level} node at leaf ${expected.leafIndex} does not verify`,
                )
              if (proof.publicInputs.map(BigInt).join() !== claimToFields(expected).join()) {
                open.push(
                  `page ${page} level ${level} node at leaf ${expected.leafIndex} publishes a claim the fold does not`,
                )
              }
              return {
                claim,
                publicInputs: proof.publicInputs,
                proofFields: proof.proofFields,
                isNode: true,
              }
            }),
          )
        }
        if (roots.length % 2 === 1) pairs.push(roots[roots.length - 1]!)
        return Promise.all(pairs)
      }),
    )
    pageRoots.splice(0, pageRoots.length, ...next)
  }
  const roots = pageRoots.flat()
  if (roots.length > budget) {
    open.push(
      `${roots.length} page roots after ${levels} fold level(s); the escrow verifies ${budget}`,
    )
  }
  for (const root of roots) {
    if (root.claim.pageVkHash !== keys.pageVkHash || root.claim.nodeVkHash !== keys.nodeVkHash) {
      open.push(
        `page ${root.claim.pageIndex} root at leaf ${root.claim.leafIndex} names another key`,
      )
    }
  }

  const streamClaim = await stream
  const allStreams = Array.isArray(streamClaim)
    ? (streamClaim as readonly { page: number; claim: InflateClaim }[])
    : null
  const streamSeam = allStreams
    ? allStreams.length === pageContents.size &&
      allStreams.every(
        ({ page, claim }, i) =>
          page === i && pageContents.get(page) === BigInt(claim.contentCommit) && claim.closed,
      )
    : streamClaim !== null &&
      firstPageContent !== null &&
      BigInt((streamClaim as InflateClaim).contentCommit) === firstPageContent
  if (!streamSeam) open.push("the page set did not read every authenticated stream")
  return {
    leafCount,
    roots,
    nodeCount,
    levels,
    budget,
    figures,
    largest: largest.toString(),
    dest: unpackDest(dest),
    senderCommit: toField(senderCommit),
    currencyMask,
    streamSeam,
    open,
    ms: Date.now() - started,
  }
}

/** A claim's public inputs as bigints, for holding a node's proof to the fold's expectation. */
function claimToFields(c: PageLeafClaim): bigint[] {
  const state = (s: PageLeafClaim["stateIn"]) =>
    [
      s.mode,
      s.ret,
      s.litDepth,
      s.esc,
      s.oct,
      s.octN,
      s.hexHi,
      s.hexHave,
      s.dictDepth,
      s.numNeg,
      s.numInt,
      s.numDot,
      s.acc,
      s.accLen,
      s.lastName,
      s.lastTok,
      s.shown,
      s.hint,
      s.drawing,
      s.sep,
      s.codeHi,
      s.codeHave,
      s.numFrac,
      s.numFdigits,
      s.ops,
      s.sizeFx,
      s.scaleFx,
      s.lineX,
      s.lineY,
      s.penX,
      s.drawnTo,
      s.drawnY,
      s.runWidth,
      s.runNonempty,
    ].map((v) => (typeof v === "boolean" ? (v ? 1n : 0n) : BigInt(v)))
  return [
    c.pageIndex,
    c.leafIndex,
    c.windowOffset,
    c.windowLen,
    c.contentStateIn,
    c.contentStateOut,
    c.fontsCommit,
    c.fontIn,
    c.fontOut,
    c.unmapped,
    c.candChainIn,
    c.candChainOut,
    c.candCount,
    c.maxMinor,
    ...c.dest,
    c.textOffsetIn,
    c.textOffsetOut,
    c.last ? 1 : 0,
    c.haloBack,
    ...c.haloFwd,
    ...c.ownHead,
    c.ownTail,
    c.textHeadCommit,
    c.textFwdHaloCommit,
    c.textTailCommit,
    c.textBackHaloCommit,
  ]
    .map((v) => BigInt(v))
    .concat(state(c.stateIn), state(c.stateOut), [
      c.pageVkHash,
      c.nodeVkHash,
      c.senderCommit,
      BigInt(c.currencyMask),
    ])
}

function unpackDest(packed: bigint[]): DestState {
  return {
    iban: `0x${packed[0]!.toString(16)}`,
    ibanSplit: packed[1] !== 0n,
    sort: `0x${packed[2]!.toString(16)}`,
    sortSplit: packed[3] !== 0n,
    account: `0x${packed[4]!.toString(16)}`,
    accountSplit: packed[5] !== 0n,
  }
}

export interface AttachmentProof {
  /** Present only for the complete file-bound PDF protocol. Legacy cached proofs lack it. */
  streams?: StreamsOutcome
  stream: StreamOutcome
  pages: { proved: true; proof: PagesProof } | { proved: false; refusal: string }
  objects: { proved: true; proof: ObjectsProof } | { proved: false; refusal: string }
}

/**
 * `join_attachment`'s two objects seams, off the proofs' public inputs: every root read through the
 * objects root's font table, and its page fold is every page the roots close, in order.
 */
export function objectsSeams(
  objects: ObjectsProof,
  pages: PagesProof,
  streams?: readonly PageStreamProof[],
): string[] {
  const open: string[] = []
  const fonts = BigInt(objects.fontsCommit)
  if (pages.roots.some((root) => BigInt(root.claim.fontsCommit) !== fonts)) {
    open.push("a page root read through another font table")
  }
  const closed = pages.roots.filter((root) => root.claim.last)
  if (!streams || streams.length !== closed.length)
    return [...open, "the file is missing an authenticated stream for every page"]
  if (closed.some((root, i) => root.claim.pageIndex !== i || streams[i]?.page !== i))
    open.push("the pages and streams are not in attachment order")
  const fold = pagesFold(
    closed.map((root) => BigInt(root.claim.contentStateOut)),
    closed.map((root) => BigInt(root.claim.fontsCommit)),
    streams.map(({ claim }) => ({
      compressedCommit: BigInt(claim.compressedCommit),
      compressedOffset: claim.compressedOffset,
      compressedLen: claim.compressedLen,
    })),
  )
  if (fold !== BigInt(objects.pagesCommit)) open.push("the page set is not the file's")
  return open
}

/** All missing proofs and joins, including failures retained by the prover's independent lanes. */
export function attachmentOpen(attachment: AttachmentProof): string[] {
  const { stream, pages, objects } = attachment
  const open = [
    ...(attachment.streams
      ? attachment.streams.proved
        ? attachment.streams.proofs.flatMap((proof) =>
            streamOpen(proof).map((why) => `page ${proof.page}: ${why}`),
          )
        : [attachment.streams.refusal]
      : ["legacy stream proof does not authenticate every PDF page"]
    ).map((why) => `Content stream: ${why}`),
    ...(pages.proved ? pages.proof.open : [pages.refusal]).map((why) => `Pages: ${why}`),
    ...(objects.proved ? objects.proof.open : [objects.refusal]).map(
      (why) => `PDF objects: ${why}`,
    ),
  ]
  if (pages.proved && objects.proved)
    open.push(
      ...objectsSeams(
        objects.proof,
        pages.proof,
        attachment.streams?.proved ? attachment.streams.proofs : undefined,
      ),
    )
  if (pages.proved && (pages.proof.roots.length === 0 || pages.proof.roots.length > MAX_PAGE_ROOTS))
    open.push(
      `The PDF has ${pages.proof.roots.length} page roots; the escrow accepts 1 to ${MAX_PAGE_ROOTS}`,
    )
  return open
}

/** What the escrow's attachment slots take, once all three lanes proved and every seam closed. */
export function attachmentProofs(attachment: AttachmentProof): AttachmentProofs | null {
  const { stream, pages, objects } = attachment
  if (attachmentOpen(attachment).length > 0 || !stream.proved || !pages.proved || !objects.proved)
    return null
  return {
    inflate: stream.proof.lane,
    streams: attachment.streams?.proved ? attachment.streams.proofs.map((proof) => proof.lane) : [],
    roots: pages.proof.roots.map((root) => ({
      publicInputs: root.publicInputs,
      proofFields: root.proofFields,
      isNode: root.isNode,
    })),
    objects: { publicInputs: objects.proof.publicInputs, proofFields: objects.proof.proofFields },
  }
}
