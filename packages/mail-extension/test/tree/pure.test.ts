/** The split, the codecs and the seam rules, with no proving in sight. */

import { describe, expect, it } from "vitest"
import {
  assertRoundTrip,
  foldClaims,
  foldFailure,
  fromPublicInputs,
  type RangeClaim,
  toPublicInputs,
} from "../../src/prove/tree/claim"
import {
  CHUNK_BYTES,
  CLAIM_FIELDS,
  HALO_BACK,
  HALO_FWD,
  INVOICE_BATCH,
  LEAF_WINDOW,
} from "../../src/prove/tree/constants"
import { batchCount, planLeaves, proofCount } from "../../src/prove/tree/plan"
import {
  invoiceCapsules,
  KEYS_CAPSULE_SLOT,
  type LeafProof,
  SLOT_CAPSULE_BASE,
} from "../../src/prove/tree/witness"
import { compressBlocks, digest, SHA256_IV } from "../../src/prove/tree/sha256"
import { leafWindow } from "../../src/prove/tree/window"
import { createHash } from "node:crypto"

const bytes = (n: number, seed = 1) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 17) % 251)

describe("planLeaves", () => {
  it("covers the body with whole chunks and one short tail", () => {
    const plan = planLeaves(CHUNK_BYTES * 3 + 7)
    expect(plan.chunks.map((c) => c.len)).toEqual([CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES, 7])
    expect(plan.chunks.filter((c) => c.final)).toHaveLength(1)
    expect(plan.chunks[3].final).toBe(true)
  })

  it("costs one proof a chunk and nothing above them", () => {
    for (const count of [1, 2, 3, 5, 7, INVOICE_BATCH]) {
      const plan = planLeaves(CHUNK_BYTES * (count - 1) + 1)
      expect(plan.chunks).toHaveLength(count)
      expect(proofCount(plan)).toBe(count)
    }
  })

  // A batch bounds a fold call, not an invoice. One chunk past a batch is one more call, not a
  // refusal, and that is the whole point of the batching.
  it("costs a fold call a batch, and takes a body past one batch", () => {
    expect(batchCount(planLeaves(CHUNK_BYTES))).toBe(1)
    expect(batchCount(planLeaves(CHUNK_BYTES * INVOICE_BATCH))).toBe(1)
    expect(batchCount(planLeaves(CHUNK_BYTES * INVOICE_BATCH + 1))).toBe(2)
    expect(batchCount(planLeaves(CHUNK_BYTES * INVOICE_BATCH * 4))).toBe(4)

    const long = planLeaves(CHUNK_BYTES * (INVOICE_BATCH * 3 + 2))
    expect(long.chunks).toHaveLength(INVOICE_BATCH * 3 + 2)
    expect(proofCount(long)).toBe(INVOICE_BATCH * 3 + 2)
    expect(batchCount(long)).toBe(4)
  })

  it("refuses an empty body", () => {
    expect(() => planLeaves(0)).toThrow(/body is empty/)
  })
})

describe("leafWindow", () => {
  it("is the chunk with its neighbours' bytes on both sides", () => {
    const body = bytes(CHUNK_BYTES * 2)
    const plan = planLeaves(body.length)
    const window = leafWindow(body, plan.chunks[1])
    expect(window).toHaveLength(LEAF_WINDOW)
    expect(Array.from(window.subarray(0, HALO_BACK))).toEqual(
      Array.from(body.subarray(CHUNK_BYTES - HALO_BACK, CHUNK_BYTES)),
    )
    expect(Array.from(window.subarray(HALO_BACK, HALO_BACK + CHUNK_BYTES))).toEqual(
      Array.from(body.subarray(CHUNK_BYTES)),
    )
  })

  it("reads zero off either end of the body, which is what the monolithic scan reads there", () => {
    const body = bytes(100)
    const window = leafWindow(body, planLeaves(body.length).chunks[0])
    expect(Array.from(window.subarray(0, HALO_BACK))).toEqual(new Array(HALO_BACK).fill(0))
    expect(Array.from(window.subarray(HALO_BACK + 100, HALO_BACK + 100 + HALO_FWD))).toEqual(
      new Array(HALO_FWD).fill(0),
    )
  })
})

describe("sha256", () => {
  it("agrees with the platform over a whole message", () => {
    for (const n of [0, 1, 63, 64, 65, CHUNK_BYTES, CHUNK_BYTES + 7]) {
      const body = bytes(n, n)
      expect(Buffer.from(digest(body)).toString("hex")).toBe(
        createHash("sha256").update(body).digest("hex"),
      )
    }
  })

  it("chains midstates across a chunk boundary", () => {
    const body = bytes(CHUNK_BYTES * 2)
    const once = compressBlocks(SHA256_IV, body)
    const twice = compressBlocks(
      compressBlocks(SHA256_IV, body.subarray(0, CHUNK_BYTES)),
      body.subarray(CHUNK_BYTES),
    )
    expect(twice).toEqual(once)
  })
})

describe("claim codec", () => {
  const fields = Array.from({ length: CLAIM_FIELDS }, (_, i) => `0x${(i + 1).toString(16)}`)

  /** `is_final`, and `DestState`'s three split flags. A bool field cannot carry the index. */
  const BOOLS = new Set([20, 48, 50, 52])

  it("round-trips every field position", () => {
    const sample = fields.map((f, i) => (BOOLS.has(i) ? "0x1" : f))
    const claim = fromPublicInputs(sample)
    expect(toPublicInputs(claim).map(BigInt)).toEqual(sample.map(BigInt))
    expect(assertRoundTrip(sample)).toEqual(claim)
  })

  it("refuses a claim of the wrong width", () => {
    expect(() => fromPublicInputs(fields.slice(1))).toThrow(
      new RegExp(`${CLAIM_FIELDS - 1} public inputs`),
    )
  })
})

describe("foldFailure", () => {
  const base = fromPublicInputs(Array.from({ length: CLAIM_FIELDS }, () => "0x0"))
  const left = { ...base, chunkCount: 1, byteLen: CHUNK_BYTES }
  const right = { ...base, chunkCount: 1, firstIndex: 1, startOffset: CHUNK_BYTES, byteLen: 9 }

  it("accepts adjacent leaves", () => {
    expect(foldFailure(left, right)).toBeNull()
  })

  it("names the assertion for each way a seam can fail", () => {
    expect(foldFailure({ ...left, isFinal: true }, right)).toMatch(/left range cannot be the final/)
    expect(foldFailure(left, { ...right, startOffset: 0 })).toMatch(/ranges are not adjacent/)
    expect(foldFailure(left, { ...right, firstIndex: 5 })).toMatch(/chunk indices are not adjacent/)
    expect(foldFailure(left, { ...right, headCommit: "0x9" })).toMatch(/forward halo/)
    expect(foldFailure(left, { ...right, backHaloCommit: "0x9" })).toMatch(/back halo/)
    expect(foldFailure(left, { ...right, shaStateIn: [1, 0, 0, 0, 0, 0, 0, 0] })).toMatch(
      /sha state/,
    )
    expect(foldFailure(left, { ...right, candChainIn: "0x9" })).toMatch(/candidate chain/)
    expect(foldFailure(left, { ...right, inflateBitIn: 1 })).toMatch(/inflate bit cursor/)
  })
})

describe("foldClaims", () => {
  const base = fromPublicInputs(Array.from({ length: CLAIM_FIELDS }, () => "0x0"))
  const leaf = (i: number, extra: Partial<RangeClaim> = {}): RangeClaim => ({
    ...base,
    firstIndex: i,
    chunkCount: 1,
    startOffset: i * CHUNK_BYTES,
    byteLen: CHUNK_BYTES,
    ...extra,
  })

  it("joins a run of leaves the way the escrow does", () => {
    const whole = foldClaims([
      leaf(0, { candCount: 2, maxMinor: "0x2" }),
      leaf(1, { candCount: 1, maxMinor: "0x9" }),
      leaf(2, { byteLen: 7, isFinal: true, bodyDigest: ["0x7", "0x8"] }),
    ])
    expect(whole.chunkCount).toBe(3)
    expect(whole.byteLen).toBe(CHUNK_BYTES * 2 + 7)
    expect(whole.candCount).toBe(3)
    // Amounts are ordered as numbers, so the larger wins wherever it sits.
    expect(whole.maxMinor).toBe("0x9")
    expect(whole.isFinal).toBe(true)
    expect(whole.bodyDigest).toEqual(["0x7", "0x8"])
  })

  it("throws the assertion the escrow would have failed on", () => {
    expect(() => foldClaims([leaf(0), leaf(2)])).toThrow(/chunk indices are not adjacent/)
  })

  it("refuses an empty set", () => {
    expect(() => foldClaims([])).toThrow(/no leaf/)
  })
})

describe("invoiceCapsules", () => {
  const claimOf = (index: number): RangeClaim =>
    fromPublicInputs(
      Array.from({ length: CLAIM_FIELDS }, (_, i) => (i === 0 ? `0x${index.toString(16)}` : "0x0")),
    )
  const leafOf = (index: number): LeafProof => ({
    claim: claimOf(index),
    proofFields: [`0x${(index + 100).toString(16)}`],
  })
  const keys = {
    leaf: { fields: ["0xaa", "0xab"], hash: "0xa0" },
    leafFinal: { fields: ["0xbb", "0xbc"], hash: "0xb0" },
  }
  const at = (capsules: ReturnType<typeof invoiceCapsules>, slot: number) =>
    capsules.find((c) => c.slot === slot)

  it("carries both keys in the order LeafKeys names them", () => {
    const capsules = invoiceCapsules([leafOf(0)], keys)
    expect(at(capsules, KEYS_CAPSULE_SLOT)?.fields).toEqual(["0xaa", "0xab", "0xbb", "0xbc"])
  })

  it("lays the leaves out in batch and slot order", () => {
    const leaves = Array.from({ length: INVOICE_BATCH * 2 }, (_, i) => leafOf(i))
    const capsules = invoiceCapsules(leaves, keys)
    expect(capsules).toHaveLength(1 + INVOICE_BATCH * 2)
    for (let i = 0; i < INVOICE_BATCH * 2; i++) {
      expect(BigInt(at(capsules, SLOT_CAPSULE_BASE + i)!.fields[0])).toBe(BigInt(i))
    }
  })

  // Every slot in a batch is verified whether it is counted or not, so a short last batch has to
  // carry something that verifies. A leaf that already proved is the only such thing.
  it("pads a short last batch with the final leaf", () => {
    const capsules = invoiceCapsules([leafOf(0), leafOf(1), leafOf(2)], keys)
    expect(capsules).toHaveLength(1 + INVOICE_BATCH)
    for (let slot = 3; slot < INVOICE_BATCH; slot++) {
      expect(BigInt(at(capsules, SLOT_CAPSULE_BASE + slot)!.fields[0])).toBe(2n)
    }
  })

  it("gives a body over one batch a capsule for every slot of every batch", () => {
    const leaves = Array.from({ length: INVOICE_BATCH * 3 + 2 }, (_, i) => leafOf(i))
    const capsules = invoiceCapsules(leaves, keys)
    expect(capsules).toHaveLength(1 + INVOICE_BATCH * 4)
    expect(new Set(capsules.map((c) => c.slot)).size).toBe(capsules.length)
  })

  it("refuses an invoice with no leaf", () => {
    expect(() => invoiceCapsules([], keys)).toThrow(/no leaf/)
  })
})
