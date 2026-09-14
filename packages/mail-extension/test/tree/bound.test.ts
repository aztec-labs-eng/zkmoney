import { describe, expect, it } from "vitest"
import { boundFixture } from "./boundFixtures"
import {
  boundFields,
  boundInputs,
  boundJoinFailure,
  foldBoundClaims,
  readBoundClaim,
  BOUND_FIELDS,
} from "../../src/prove/tree/bound"
import { assertBoundBody, planBoundLeaves, MIME_CHUNK_BYTES } from "../../src/prove/tree/boundOrchestrate"
import { MIME_HEADER_HINT } from "../../src/prove/tree/mime"
import { digest } from "../../src/prove/tree/sha256"
import { planLeaves } from "../../src/prove/tree/plan"
import { toField } from "../../src/prove/tree/field"
import { pdfEnvelope } from "../../src/prove/tree/payload"
const pair = () => {
  const { claim } = boundFixture()
  const left = structuredClone(claim),
    right = structuredClone(claim)
  left.range.kind = 0
  right.range.firstIndex = 1
  right.range.startOffset = left.range.byteLen
  right.range.shaStateIn = left.range.shaStateOut
  right.range.headCommit = left.range.fwdHaloCommit
  right.range.backHaloCommit = left.range.tailCommit
  right.decodeIn = structuredClone(left.decodeOut)
  right.stateIn = left.stateOut
  right.carryIn = structuredClone(left.carryOut)
  right.countIn = left.countOut
  right.mimeStateInCommit = left.mimeStateOutCommit
  return { left, right }
}
describe("bound body ABI and continuity", () => {
  it("round trips every public field and emits the circuit's exact parameter names", () => {
    const { claim } = boundFixture()
    expect(boundFields(claim)).toHaveLength(BOUND_FIELDS)
    expect(readBoundClaim(boundFields(claim))).toEqual(claim)
    const inputs = boundInputs(claim) as any
    expect(inputs.mime_boundary_commit).toBe(claim.mimeBoundaryCommit)
    expect(inputs.range.sha_state_in).toEqual(claim.range.shaStateIn)
    expect(inputs.carry_out.value).toBe(claim.carryOut.value)
  })
  it.each(["payloadStart", "payloadEnd", "mimeBoundaryCommit", "mimeStateInCommit", "transportProfile", "stateIn", "countIn"] as const)(
    "rejects a changed %s at a join",
    (field) => {
      const { left, right } = pair()
      expect(boundJoinFailure(left, right)).toBeNull()
      if (typeof right[field] === "number") (right[field] as number) += 1
      else (right[field] as string) = toField(BigInt(right[field]) + 1n)
      expect(boundJoinFailure(left, right)).not.toBeNull()
    },
  )
  it("rejects changed decoder phase, carry and key set", () => {
    for (const edit of [
      (c: any) => c.decodeIn.phase++,
      (c: any) => (c.carryIn.value = toField(BigInt(c.carryIn.value) + 1n)),
      (c: any) => (c.keyHashes[0] = "1"),
    ]) {
      const { left, right } = pair()
      edit(right)
      expect(() => foldBoundClaims(left, right)).toThrow()
    }
  })
  it("rejects noncanonical decoder and carry public fields", () => {
    const { claim } = boundFixture()
    claim.decodeOut.phase = 4
    expect(() => readBoundClaim(boundFields(claim))).toThrow(/decoder/)
    claim.decodeOut.phase = 0
    claim.carryOut = { value: "256", len: 1 }
    expect(() => readBoundClaim(boundFields(claim))).toThrow(/carry/)
  })
  it("rejects economic and sender evidence in every transport-only placeholder", () => {
    for (const edit of [
      (c: ReturnType<typeof boundFixture>["claim"]) => c.range.candCount++,
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.maxMinor = "1"),
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.candChainOut = "1"),
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.refStateOut[0] = "1"),
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.dest.iban = "1"),
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.dest.sortSplit = true),
      (c: ReturnType<typeof boundFixture>["claim"]) => c.range.inflateBitOut++,
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.senderCommit = "1"),
      (c: ReturnType<typeof boundFixture>["claim"]) => (c.range.decodedCommit = "1"),
    ]) {
      const { claim } = boundFixture()
      edit(claim)
      expect(() => readBoundClaim(boundFields(claim))).toThrow(/transport publishes/)
    }
  })
  it("closes the entire signed PDF and rejects prefix, tail and file substitution", () => {
    const { claim, payload, body } = boundFixture()
    expect(() => assertBoundBody(claim, payload, body.length, digest(body), 1)).not.toThrow()
    for (const edit of [
      (c: typeof claim) => c.countOut--,
      (c: typeof claim) => c.payloadStart++,
      (c: typeof claim) => c.range.byteLen--,
      (c: typeof claim) => (c.stateOut = "1"),
      (c: typeof claim) => (c.mimeBoundaryCommit = "1"),
      (c: typeof claim) => (c.mimeStateInCommit = "1"),
      (c: typeof claim) => (c.mimeStateOutCommit = "1"),
      (c: typeof claim) => (c.transportProfile = 2),
    ]) {
      const altered = structuredClone(claim)
      edit(altered)
      expect(() => assertBoundBody(altered, payload, body.length, digest(body), 1)).toThrow()
    }
  })
  it("cuts a generic chunk short rather than gather more header bytes than the hint", () => {
    const body = new Uint8Array(4096).fill(65)
    // Every byte of the second kilobyte is a header byte: that chunk must end after the hint's worth.
    const mask = new Uint8Array(body.length)
    mask.fill(1, 1024, 2048)
    const chunks = planBoundLeaves(body, undefined, mask).chunks
    expect(chunks[0]!.len).toBe(1024)
    expect(chunks[1]!.start).toBe(1024)
    expect(chunks[1]!.len).toBe(MIME_HEADER_HINT)
    for (const chunk of chunks) {
      expect(Array.from(mask.subarray(chunk.start, chunk.start + chunk.len)).filter(Boolean).length).toBeLessThanOrEqual(MIME_HEADER_HINT)
      if (chunk.start + chunk.len !== body.length) expect(chunk.len % 64).toBe(0)
    }
  })
  it("allows a body larger than the legacy transaction leaf budget for recursive folding", () => {
    const body = new TextEncoder().encode("!".repeat(5120 * 20 + 20))
    expect(() => planLeaves(body)).toThrow(/needs 21 leaves/)
    expect(planBoundLeaves(body).chunks).toHaveLength(Math.ceil(body.length / MIME_CHUNK_BYTES))
  })
  it("authenticates opaque epilogue and filename metadata while refusing incomplete framing", () => {
    const { body, payload } = boundFixture()
    expect(() => pdfEnvelope(body, payload)).not.toThrow()
    const extra = new Uint8Array(body.length + 1)
    extra.set(body)
    extra[body.length] = 65
    expect(() => pdfEnvelope(extra, payload)).not.toThrow()
    const altered = new TextDecoder()
      .decode(body)
      .replace('filename="synthetic.pdf"', 'filename="different.pdf"')
    expect(() => pdfEnvelope(new TextEncoder().encode(altered), payload)).not.toThrow()
    const incomplete = new TextDecoder().decode(body).replace("--proof_boundary--", "--wrong_boundary--")
    expect(() => pdfEnvelope(new TextEncoder().encode(incomplete), payload)).toThrow(/closes/)
  })
})
