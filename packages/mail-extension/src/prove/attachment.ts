/**
 * The attachment lanes over a signed body's PDF: the content stream proved inflated, and the page
 * leaves proved over its plaintext, each held to the proof before it.
 *
 * Three seams make the PDF's figures a proven reading of the signed bytes: the base64 leaf publishes
 * `decoded_commit` over the window holding the stream, the inflate proof publishes the same value
 * over the compressed bytes it walked and `content_commit` over the plaintext, and the first page's
 * last leaf leaves its content sponge exactly there. The pay page and the e2e harness run these
 * same steps; only the reporting differs.
 */

import { expandObjectStreams, parsePdfObjects } from "../invoice/pdfObjects"
import { fromPublicInputs as inflateClaim, type InflateClaim } from "./inflate/claim"
import { parseDeflate } from "./inflate/parse"
import { contentStreams, type ContentStream } from "./inflate/span"
import { inflateInputs } from "./inflate/witness"
import { scanPage } from "./page/figures"
import { buildFontTable } from "./page/font"
import { pageContentBytes, pdfPages } from "./page/pdf"
import {
  claimFromPublicInputs,
  joinFailure,
  pageLeafInputs,
  planPageLeaves,
  type PageLeafClaim,
} from "./page/witness"
import type { DestState, RangeClaim } from "./tree/claim"
import { CAND_CHAIN_SEED } from "./tree/constants"
import { locateDecoded, type DecodedWindow } from "./tree/decoded"
import type { LeafPlan } from "./tree/plan"
import type { ProvingPort } from "./tree/port"
import { MAX_PAGE_LEAVES } from "./tree/witness"

export interface LocatedStream {
  stream: ContentStream
  at: DecodedWindow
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

export interface StreamProof {
  page: number
  compressedLen: number
  inflatedLen: number
  tokens: number
  claim: InflateClaim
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
  return names.filter(([key]) => !proof.seams[key]).map(([, name]) => name)
}

/** Proves the first located stream inflated and holds it to the leaf that decoded its window. */
export async function proveStream(
  port: ProvingPort,
  streams: StreamPlan,
  leaves: readonly RangeClaim[],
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
  const leaf = leaves[at.chunk.index]!
  const trace = parseDeflate(stream.bytes)
  const started = Date.now()
  const proof = await port.prove("inflate", {
    witness: inflateInputs(trace),
    span: { offset: at.decodedOffset, len: at.decodedLen },
  })
  const verified = await port.verify("inflate", proof)
  const claim = inflateClaim(proof.publicInputs)
  const same = (a: string, b: string) => BigInt(a) === BigInt(b)
  return {
    proved: true,
    proof: {
      page: stream.page,
      compressedLen: stream.span.len,
      inflatedLen: trace.output.length,
      tokens: trace.tokens.length,
      claim,
      seams: {
        verifies: verified,
        decodedBytes: same(claim.compressedCommit, leaf.decodedCommit),
        window:
          claim.compressedOffset === leaf.decodedOffset && claim.compressedLen === leaf.decodedLen,
        closed: claim.closed,
      },
      ms: Date.now() - started,
    },
  }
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

export interface PagesOptions {
  onPage?: (note: PageNote) => void
  onLeaf?: (note: PageLeafNote) => void
}

export interface PagesProof {
  leafCount: number
  figures: number
  /** Minor units, decimal. */
  largest: string
  /** The account the page leaves read, in the leaves' own state. */
  dest: DestState
  /** The first page's last leaf leaves the content sponge where the inflate proof left it. */
  streamSeam: boolean
  /** Seams that did not close. Empty means every leaf chains and the first page read the stream. */
  open: string[]
  ms: number
}

/** Proves every page's leaves in chain, and holds the first page to the inflate proof's plaintext. */
export async function provePages(
  port: ProvingPort,
  pdf: Uint8Array,
  stream: InflateClaim | null,
  options: PagesOptions = {},
): Promise<PagesProof> {
  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)
  const pages = pdfPages(document)
  let chain = CAND_CHAIN_SEED
  const open: string[] = []
  let figures = 0
  let largest = 0n
  let firstPageContent: bigint | null = null
  let leafCount = 0
  let dest: bigint[] = [0n, 0n, 0n, 0n, 0n, 0n]
  const started = Date.now()
  for (const [index, page] of pages.entries()) {
    const content = await pageContentBytes(document, page)
    if (content === null) {
      open.push(`page ${index} has no content stream the reader can inflate`)
      continue
    }
    const table = await buildFontTable(document, page)
    const leaves = planPageLeaves(scanPage(content, table), index, chain)
    options.onPage?.({
      index,
      contentBytes: content.length,
      leaves: leaves.length,
      fonts: table.fonts.length,
    })
    let prev: PageLeafClaim | null = null
    for (const leaf of leaves) {
      const proof = await port.prove("pageFigures", pageLeafInputs(leaf, table))
      const verified = await port.verify("pageFigures", proof)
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
      prev = claim
    }
    if (prev && !prev.last) open.push(`page ${index}'s leaves do not reach its last`)
    if (index === 0 && prev) firstPageContent = prev.contentStateOut
    if (prev) chain = prev.candChainOut
  }
  if (leafCount > MAX_PAGE_LEAVES) {
    open.push(`${leafCount} page leaves; the escrow verifies ${MAX_PAGE_LEAVES}`)
  }
  const streamSeam =
    stream !== null &&
    firstPageContent !== null &&
    BigInt(stream.contentCommit) === firstPageContent
  if (!streamSeam) open.push("first page did not read the stream")
  return {
    leafCount,
    figures,
    largest: largest.toString(),
    dest: unpackDest(dest),
    streamSeam,
    open,
    ms: Date.now() - started,
  }
}

/** `invoice_destination::merge` over two packed states: a value once, a split where they differ. */
function mergePackedDest(left: bigint[], right: bigint[]): bigint[] {
  const out = [...left]
  for (const at of [0, 2, 4]) {
    const l = left[at]!
    const r = right[at]!
    out[at] = l === 0n ? r : l
    out[at + 1] = left[at + 1]! | right[at + 1]! | (l !== 0n && r !== 0n && l !== r ? 1n : 0n)
  }
  return out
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
  stream: StreamOutcome
  pages: { proved: true; proof: PagesProof } | { proved: false; refusal: string }
}
