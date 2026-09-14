/** Full signed-body decoding, then pairwise recursion to one authenticated PDF body root. */
import { FILE_SEED } from "../objects/constants"
import { fileFlush, fileSponge } from "../objects/state"
import {
  boundFields,
  boundInputs,
  BOUND_CIRCUITS,
  foldBoundClaims,
  readBoundClaim,
  sameFields,
  type BoundBodyClaim,
  type BoundBodyProof,
  type BoundBodyRoot,
  MIME_TRANSPORT_PROFILE,
  assertTransportRange,
} from "./bound"
import { CLAIM_FIELDS, HALO_BACK, KIND_BASE64, KIND_FINAL, KIND_INTERIOR } from "./constants"
import { toField, ZERO_FIELD } from "./field"
import type { LeafKeys, LeafStep } from "./orchestrate"
import { pdfEnvelope, type PdfPayload } from "./payload"
import { windowCommit } from "../inflate/claim"
import type { ChunkPlan, LeafPlan } from "./plan"
import type { CircuitId, ProvingPort } from "./port"
import { findSender } from "./sender"
import { compressBlocks, digest, packDigest, SHA256_IV } from "./sha256"
import { CHAIN_START, leafInputMap, type LeafProof } from "./witness"
import { chunkBytes, leafWindow } from "./window"
import {
  advanceMime, advancePdfMime, gatherMimeHeaders, initialMimeState, mimeHeaderMask, mimeStateCommit, mimeStateInputs,
  MIME_HEADER_HINT,
} from "./mime"

/** Client resource cap, independent of the settlement transaction's constant one-root budget. */
export const MAX_BOUND_BODY_LEAVES = 1024
export const MIME_CHUNK_BYTES = 1024
export const PDF_BASE64_CHUNK_BYTES = 5120

/** Only an authenticated PDF interval can use the larger decoder-only circuit. */
/**
 * A generic chunk is cut short so it holds at most `MIME_HEADER_HINT` bytes the MIME parser reads
 * as headers, which is what its leaf can gather. The mask comes from the payload's own traversal,
 * so every caller plans the same leaves; `headerMask` overrides it only in tests.
 */
export function planBoundLeaves(body: Uint8Array, payload?: PdfPayload, headerMask?: Uint8Array): LeafPlan {
  if (!headerMask && payload?.mime) {
    headerMask = mimeHeaderMask(
      initialMimeState(payload.mime.boundary, payload.mime.boundary_len),
      body,
      { start: payload.start, end: payload.end },
    )
  }
  if (body.length === 0) throw new Error("signed body is empty")
  if (
    payload &&
    (!Number.isSafeInteger(payload.start) ||
      !Number.isSafeInteger(payload.end) ||
      payload.start < 0 ||
      payload.end <= payload.start ||
      payload.end >= body.length)
  )
    throw new Error("the PDF payload has no complete signed byte interval")
  const fastStart = payload ? Math.ceil(payload.start / 64) * 64 : body.length
  const fastEnd = payload ? Math.floor(payload.end / 64) * 64 : 0
  const chunks: ChunkPlan[] = []
  let start = 0
  while (start < body.length) {
    let len = Math.min(MIME_CHUNK_BYTES, body.length - start)
    let kind: ChunkPlan["kind"] = start + len === body.length ? "final" : "sweep"
    if (start >= fastStart && fastEnd - start >= MIME_CHUNK_BYTES) {
      len = Math.min(PDF_BASE64_CHUNK_BYTES, fastEnd - start)
      kind = "base64"
    } else if (start < fastStart && fastStart < start + len && fastEnd - fastStart >= MIME_CHUNK_BYTES) {
      len = fastStart - start
      kind = "sweep"
    }
    if (kind !== "base64" && headerMask) {
      let held = 0
      for (let i = start; i < start + len; i++) {
        if (headerMask[i] && ++held > MIME_HEADER_HINT) {
          // Cut at the last whole block before the byte that would overflow; 64 bytes can never.
          len = Math.max(64, Math.floor((i - start) / 64) * 64)
          break
        }
      }
      kind = start + len === body.length ? "final" : "sweep"
    }
    chunks.push({ index: chunks.length, start, len, kind })
    if (chunks.length > MAX_BOUND_BODY_LEAVES)
      throw new Error("signed body exceeds the local proving resource limit")
    start += len
  }
  return { bodyLen: body.length, chunks }
}
export interface BoundBodyReport {
  body: BoundBodyProof
  leaves: LeafProof[]
  keys: LeafKeys
  bodyDigest: Uint8Array
  timings: LeafStep[]
  totalMs: number
}
export interface BoundBodyOptions {
  senderDomain?: string
  onProof?: (note: { circuit: CircuitId; executeMs: number; proveMs: number }) => void
}

export async function proveBoundBody(
  body: Uint8Array,
  payload: PdfPayload,
  port: ProvingPort,
  options: BoundBodyOptions = {},
): Promise<BoundBodyReport> {
  const started = Date.now()
  const envelope = pdfEnvelope(body, payload)
  const span = { start: payload.start, end: payload.end }
  const plan = planBoundLeaves(body, payload)
  const keys = await Promise.all(BOUND_CIRCUITS.map((circuit) => port.vk(circuit)))
  const keyHashes = keys.map((key) => key.hash)
  let sha = Array.from(SHA256_IV)
  let mime = envelope.initial
  let binding = {
    boundary: envelope.boundary,
    boundary_len: envelope.boundary_len,
    mime_in: mimeStateInputs(mime),
    payload_start: payload.start,
    payload_end: payload.end,
    decode_in: { phase: 0, sextet: 0, padding: 0 },
    state_in: toField(FILE_SEED),
    carry_in: { value: ZERO_FIELD, len: 0 },
    count_in: 0,
    key_hashes: keyHashes,
    headers: Array<number>(MIME_HEADER_HINT).fill(0),
    header_len: 0,
  }
  let chain = {
    candChain: CHAIN_START.candChain,
    refState: CHAIN_START.refState,
    inflateBit: CHAIN_START.inflateBit,
  }
  const leaves: LeafProof[] = []
  const timings: LeafStep[] = []
  let roots: BoundBodyRoot[] = []
  let prior: BoundBodyClaim | null = null
  const kindOf = { sweep: KIND_INTERIOR, final: KIND_FINAL, base64: KIND_BASE64 }

  for (const chunk of plan.chunks) {
    const circuit = BOUND_CIRCUITS[kindOf[chunk.kind]]!
    const witnessChunk = {
      ...chunk,
      kind: chunk.kind === "base64" ? ("sweep" as const) : chunk.kind,
    }
    const window = leafWindow(body, witnessChunk)
    const nextMime = chunk.kind === "base64"
      ? advancePdfMime(mime, chunkBytes(body, chunk), chunk.start)
      : advanceMime(mime, chunkBytes(body, chunk), chunk.start, span)
    const gathered = chunk.kind === "base64"
      ? { headers: Array<number>(MIME_HEADER_HINT).fill(0), header_len: 0 }
      : gatherMimeHeaders(mime, chunkBytes(body, chunk), chunk.start, span)
    binding = { ...binding, ...gathered }
    const inputs = leafInputMap({
      chunk: witnessChunk,
      window,
      shaStateIn: sha,
      candChainIn: chain.candChain,
      refStateIn: chain.refState,
      inflateBitIn: chain.inflateBit,
    })
    const proved = await port.prove(circuit, { ...inputs, binding })
    const claim = readBoundClaim(proved.publicInputs)
    if (
      claim.range.firstIndex !== chunk.index ||
      claim.range.chunkCount !== 1 ||
      claim.range.startOffset !== chunk.start ||
      claim.range.byteLen !== chunk.len ||
      claim.range.kind !== kindOf[chunk.kind]
    )
      throw new Error("bound leaf disagrees with its body plan")
    if (
      claim.payloadStart !== payload.start ||
      claim.payloadEnd !== payload.end ||
      !sameFields(claim.keyHashes, keyHashes)
    )
      throw new Error("bound leaf names another payload or key set")
    if (
      BigInt(claim.mimeBoundaryCommit) !==
      windowCommit(0x6d696d6562n, Uint8Array.from(envelope.boundary), 70, envelope.boundary_len)
    )
      throw new Error("bound leaf names another MIME boundary")
    if (
      BigInt(claim.mimeStateInCommit) !== BigInt(mimeStateCommit(mime)) ||
      BigInt(claim.mimeStateOutCommit) !== BigInt(mimeStateCommit(nextMime))
    )
      throw new Error("bound leaf disagrees with the complete MIME parser continuation")
    if (prior) foldBoundClaims(prior, claim)
    const verifyStarted = Date.now()
    if (!(await port.verify(circuit, proved)))
      throw new Error(`the ${circuit} proof does not verify`)
    timings.push({
      circuit,
      label: `chunk ${chunk.index}`,
      claim: claim.range,
      executeMs: proved.executeMs,
      proveMs: proved.proveMs,
      verifyMs: Date.now() - verifyStarted,
    })
    leaves.push({ claim: claim.range, proofFields: proved.proofFields })
    roots.push({
      claim,
      publicInputs: proved.publicInputs,
      proofFields: proved.proofFields,
      isNode: false,
    })
    options.onProof?.({ circuit, executeMs: proved.executeMs, proveMs: proved.proveMs })
    if (chunk.kind !== "final") sha = compressBlocks(sha, chunkBytes(body, chunk))
    chain = {
      candChain: claim.range.candChainOut,
      refState: claim.range.refStateOut,
      inflateBit: claim.range.inflateBitOut,
    }
    binding = {
      ...binding,
      decode_in: claim.decodeOut,
      state_in: claim.stateOut,
      carry_in: claim.carryOut,
      count_in: claim.countOut,
      mime_in: mimeStateInputs(nextMime),
    }
    mime = nextMime
    prior = claim
  }

  let nodeCount = 0
  while (roots.length > 1) {
    const next: BoundBodyRoot[] = []
    for (let i = 0; i < roots.length; i += 2) {
      const left = roots[i]!
      const right = roots[i + 1]
      if (!right) {
        next.push(left)
        continue
      }
      const expected = foldBoundClaims(left.claim, right.claim)
      const proof = await port.prove("bodyNode", {
        left: boundInputs(left.claim),
        left_proof: left.proofFields,
        left_is_node: left.isNode,
        right: boundInputs(right.claim),
        right_proof: right.proofFields,
        right_is_node: right.isNode,
        keys: keys.map((key) => key.fields),
      })
      if (!(await port.verify("bodyNode", proof)))
        throw new Error("the body node proof does not verify")
      if (!sameFields(proof.publicInputs, boundFields(expected)))
        throw new Error("body node publishes another folded claim")
      next.push({
        claim: readBoundClaim(proof.publicInputs),
        publicInputs: proof.publicInputs,
        proofFields: proof.proofFields,
        isNode: true,
      })
      nodeCount++
      options.onProof?.({ circuit: "bodyNode", executeMs: proof.executeMs, proveMs: proof.proveMs })
    }
    roots = next
  }
  const root = roots[0]!
  const bodyDigest = digest(body)
  assertBoundBody(root.claim, payload, body.length, bodyDigest, plan.chunks.length)
  return {
    body: { root, keys, leafCount: leaves.length, nodeCount },
    leaves,
    keys: { leaf: keys[0]!, leafFinal: keys[1]!, leafB64: keys[2]! },
    bodyDigest,
    timings,
    totalMs: Date.now() - started,
  }
}

/** The circuit remains authoritative; these checks stop an incomplete root before handoff. */
export function assertBoundBody(
  claim: BoundBodyClaim,
  payload: PdfPayload,
  bodyLen: number,
  bodyDigest: Uint8Array,
  leafCount: number,
): void {
  const range = claim.range
  assertTransportRange(range)
  if (claim.transportProfile !== MIME_TRANSPORT_PROFILE)
    throw new Error("bound root uses another MIME transport profile")
  if (
    !payload.mime ||
    BigInt(claim.mimeBoundaryCommit) !== windowCommit(
      0x6d696d6562n, Uint8Array.from(payload.mime.boundary), 70, payload.mime.boundary_len,
    ) ||
    BigInt(claim.mimeStateInCommit) !== BigInt(mimeStateCommit(payload.mime.initial)) ||
    BigInt(claim.mimeStateOutCommit) !== BigInt(mimeStateCommit(payload.mime.final))
  )
    throw new Error("bound root does not bind the complete MIME traversal")
  if (
    range.firstIndex !== 0 ||
    range.startOffset !== 0 ||
    range.chunkCount !== leafCount ||
    range.byteLen !== bodyLen ||
    range.kind !== KIND_FINAL
  )
    throw new Error("bound root does not cover the complete signed body")
  if (!sameFields(range.bodyDigest, packDigest(bodyDigest).map(toField)))
    throw new Error("bound root hashed another signed body")
  if (range.shaStateIn.join() !== Array.from(SHA256_IV).join())
    throw new Error("bound root does not start at the SHA-256 IV")
  if (range.candCount !== 0) throw new Error("body carries figures of its own beside an attachment")
  if (BigInt(range.decodedCommit) !== 0n || range.decodedOffset !== 0 || range.decodedLen !== 0)
    throw new Error("bound body publishes a legacy decoded window")
  if (
    claim.payloadStart !== payload.start ||
    claim.payloadEnd !== payload.end ||
    payload.start < 0 ||
    payload.end > bodyLen ||
    payload.start >= payload.end
  )
    throw new Error("bound root names another attachment interval")
  if (
    claim.decodeIn.phase !== 0 ||
    claim.decodeIn.sextet !== 0 ||
    claim.decodeIn.padding !== 0 ||
    claim.decodeOut.phase !== 0 ||
    claim.decodeOut.padding === 1
  )
    throw new Error("bound root does not close the base64 decoder")
  if (
    BigInt(claim.stateIn) !== FILE_SEED ||
    BigInt(claim.carryIn.value) !== 0n ||
    claim.carryIn.len !== 0 ||
    claim.countIn !== 0
  )
    throw new Error("bound root does not start at the first attachment byte")
  if (
    claim.countOut !== payload.bytes.length ||
    claim.carryOut.len !== claim.countOut % 31 ||
    fileFlush(BigInt(claim.stateOut), {
      value: BigInt(claim.carryOut.value),
      len: claim.carryOut.len,
    }) !== fileSponge(payload.bytes, FILE_SEED)
  )
    throw new Error("bound root does not cover the complete PDF file")
}
