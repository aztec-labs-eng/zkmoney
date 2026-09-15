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
  B64_CHUNK_BYTES,
  B64_LEAF_WINDOW,
  CHUNK_BYTES,
  CLAIM_FIELDS,
  CURRENCY_START,
  HALO_BACK,
  HALO_FWD,
  FOLD_WIDTHS,
  KIND_FINAL,
  LEAF_PROOF_SIZE,
  LEAF_WINDOW,
  MAX_BODY_BYTES,
  MAX_INVOICE_LEAVES,
  VKEY_SIZE,
} from "../../src/prove/tree/constants"
import {
  admitted,
  HEAD_SKIP_MAX,
  BASE64_PAD,
  foldCallCount,
  planLeaves,
  proofCount,
  headSkipAt,
} from "../../src/prove/tree/plan"
import {
  ATTACHMENT_CAPSULE_BASE,
  attachmentCapsules,
  BOUND_OBJECTS_CLAIM_FIELDS,
  INFLATE_CLAIM_FIELDS,
  invoiceCapsules,
  KEYS_CAPSULE_SLOT,
  type LeafProof,
  MAX_PAGE_ROOTS,
  OBJECTS_CLAIM_FIELDS,
  PAGE_LEAF_FIELDS,
  SLOT_CAPSULE_BASE,
} from "../../src/prove/tree/witness"
import { compressBlocks, digest, SHA256_IV } from "../../src/prove/tree/sha256"
import { leafWindow } from "../../src/prove/tree/window"
import { decodedLength, decodedOrigin, locateDecoded } from "../../src/prove/tree/decoded"
import { STREAM_WINDOW } from "../../src/prove/inflate/claim"
import { contentStreams } from "../../src/prove/inflate/span"
import { createHash } from "node:crypto"
import { deflateSync } from "node:zlib"

/** A body of ordinary text bytes: nothing here is a long enough base64 run to earn a base64 leaf. */
const bytes = (n: number, seed = 1) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 17) % 251)

/** `n` bytes of the alphabet a base64 leaf admits. */
const base64 = (n: number) =>
  Uint8Array.from({ length: n }, (_, i) =>
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i % 64),
  )

/** A text head, then a base64 payload, then a text tail — the shape of a real invoice mail. */
function attachmentBody(text: number, payload: number, tail: number): Uint8Array {
  const out = new Uint8Array(text + payload + tail)
  out.set(bytes(text), 0)
  out.set(base64(payload), text)
  out.set(bytes(tail, 7), text + payload)
  return out
}

describe("planLeaves", () => {
  it("covers the body with whole chunks and one short tail", () => {
    const plan = planLeaves(bytes(CHUNK_BYTES * 3 + 7))
    expect(plan.chunks.map((c) => c.len)).toEqual([CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES, 7])
    expect(plan.chunks.map((c) => c.kind)).toEqual(["sweep", "sweep", "sweep", "final"])
  })

  it("costs one proof a chunk and nothing above them", () => {
    for (const count of [1, 2, 3, 5, 7, MAX_INVOICE_LEAVES]) {
      const plan = planLeaves(bytes(CHUNK_BYTES * (count - 1) + 1))
      expect(plan.chunks).toHaveLength(count)
      expect(proofCount(plan)).toBe(count)
    }
  })

  // The ECCVM holds about nineteen verifications (ECCVM.md), so a body past the budget is refused
  // here rather than failing after proving. The fold calls are the set bits of the count.
  it("folds in one call per set bit of the count, and refuses a body past the budget", () => {
    expect(FOLD_WIDTHS).toEqual([16, 8, 4, 2, 1])
    expect(foldCallCount(planLeaves(bytes(CHUNK_BYTES)))).toBe(1)
    expect(foldCallCount(planLeaves(bytes(CHUNK_BYTES * 4 + 1)))).toBe(2)

    const full = planLeaves(bytes(CHUNK_BYTES * MAX_INVOICE_LEAVES))
    expect(full.chunks).toHaveLength(MAX_INVOICE_LEAVES)
    expect(proofCount(full)).toBe(MAX_INVOICE_LEAVES)
    expect(foldCallCount(full)).toBe(2)
    expect(() => planLeaves(bytes(CHUNK_BYTES * MAX_INVOICE_LEAVES + 1))).toThrow(
      new RegExp(`the escrow verifies ${MAX_INVOICE_LEAVES}`),
    )
  })

  it("refuses an empty body", () => {
    expect(() => planLeaves(new Uint8Array(0))).toThrow(/body is empty/)
  })
})

describe("planLeaves over an attachment", () => {
  it("gives a long base64 run to base64 leaves and the text around it to sweep leaves", () => {
    const plan = planLeaves(attachmentBody(CHUNK_BYTES, B64_CHUNK_BYTES * 2, 500))
    expect(plan.chunks.map((c) => c.kind)).toEqual(["sweep", "base64", "base64", "final"])
    expect(plan.chunks[1].len).toBe(B64_CHUNK_BYTES)
  })

  it("stops a base64 chunk HALO_FWD short of the run, because the leaf proves its forward halo too", () => {
    // One base64 leaf's worth of run and no more, so the shortfall is visible in the length.
    const plan = planLeaves(attachmentBody(0, B64_CHUNK_BYTES, 500))
    const b64 = plan.chunks.filter((c) => c.kind === "base64")
    expect(b64).toHaveLength(1)
    expect(b64[0].len).toBeLessThanOrEqual(B64_CHUNK_BYTES - HALO_FWD)
    // And it is a whole number of SHA blocks, so the midstate chains without a partial block.
    expect(b64[0].len % 64).toBe(0)
  })

  it("leaves a run too short to be worth a slot to the sweep", () => {
    const plan = planLeaves(attachmentBody(64, CHUNK_BYTES, 64))
    expect(plan.chunks.every((c) => c.kind !== "base64")).toBe(true)
  })

  it("ends the sweep where the attachment begins, at the next whole block", () => {
    // A 700-byte MIME head: the sweep stops at 704 so the base64 leaf decodes from the run's start,
    // four characters in, rather than the head swallowing the attachment's first 4,400 characters.
    const plan = planLeaves(attachmentBody(700, B64_CHUNK_BYTES * 2, 500))
    expect(plan.chunks.map((c) => c.kind)).toEqual(["sweep", "base64", "base64", "final"])
    expect(plan.chunks[0].len).toBe(704)
    expect(plan.chunks[1].start).toBe(704)
    expect(plan.chunks[1].headSkip).toBeDefined()
    // A run not worth a leaf does not cut the sweep short.
    const whole = planLeaves(attachmentBody(700, CHUNK_BYTES, 64))
    expect(whole.chunks[0].len).toBe(CHUNK_BYTES)
  })

  it("never makes a base64 chunk the last one, which assert_root_shape would refuse", () => {
    for (const payload of [B64_CHUNK_BYTES, B64_CHUNK_BYTES * 3, B64_CHUNK_BYTES + 1000]) {
      const plan = planLeaves(attachmentBody(200, payload, 0))
      expect(plan.chunks[plan.chunks.length - 1].kind).toBe("final")
    }
  })

  it("reaches a body the sweep alone could not", () => {
    // Sweep leaves alone cover MAX_INVOICE_LEAVES * CHUNK_BYTES. A base64 slot holds 3.2 times the
    // bytes of a swept one, so a body well past that still fits in the same slot count.
    const body = attachmentBody(CHUNK_BYTES, B64_CHUNK_BYTES * 14, 1000)
    const plan = planLeaves(body)
    expect(body.length).toBeGreaterThan(CHUNK_BYTES * MAX_INVOICE_LEAVES)
    expect(plan.chunks.length).toBeLessThanOrEqual(MAX_INVOICE_LEAVES)
  })

  it("says what the ceiling is when a body is past it", () => {
    expect(() => planLeaves(base64(MAX_BODY_BYTES * 2))).toThrow(
      new RegExp(`up to ${MAX_BODY_BYTES} bytes`),
    )
  })

  it("mirrors the circuit's alphabet", () => {
    expect(admitted(46)).toBe(false) // .
    expect(admitted(44)).toBe(false) // ,
    expect(admitted(61)).toBe(false) // = , the one base64 character refused
    expect(admitted(32)).toBe(false)
    expect(admitted(0)).toBe(false)
    expect(admitted(65)).toBe(true)
    expect(admitted(47)).toBe(true)
    expect(admitted(13)).toBe(true)
    expect([...Array(256).keys()].filter(admitted)).toHaveLength(66)
  })
})

describe("attachment capsules", () => {
  const key = (seed: number) => ({
    fields: Array.from({ length: VKEY_SIZE }, (_, i) => `0x${(seed * 1000 + i).toString(16)}`),
    hash: `0x${seed.toString(16)}`,
  })
  const proof = (width: number, seed: number) => ({
    publicInputs: Array.from({ length: width }, (_, i) => `0x${(seed + i).toString(16)}`),
    proofFields: new Array<string>(LEAF_PROOF_SIZE).fill(`0x${seed.toString(16)}`),
  })
  const leaf: LeafProof = {
    claim: fromPublicInputs(new Array<string>(CLAIM_FIELDS).fill("0x0")),
    proofFields: new Array<string>(LEAF_PROOF_SIZE).fill("0x1"),
  }
  const keys = { leaf: key(1), leafFinal: key(2), leafB64: key(3) }

  it("writes six keys, zero where the body has no attachment", () => {
    const bare = invoiceCapsules([leaf], keys)[0]
    expect(bare.slot).toBe(KEYS_CAPSULE_SLOT)
    expect(bare.fields).toHaveLength(7 * VKEY_SIZE)
    expect(bare.fields.slice(3 * VKEY_SIZE).every((f) => BigInt(f) === 0n)).toBe(true)

    const attached = invoiceCapsules([leaf], keys, {
      inflate: key(4),
      page: key(5),
      objects: key(6),
      node: key(7),
    })[0]
    expect(attached.fields.slice(3 * VKEY_SIZE, 4 * VKEY_SIZE)).toEqual(key(4).fields)
    expect(attached.fields.slice(5 * VKEY_SIZE, 6 * VKEY_SIZE)).toEqual(key(6).fields)
    expect(attached.fields.slice(6 * VKEY_SIZE)).toEqual(key(7).fields)
  })

  it("lays the lanes out where hint.nr reads them: inflate, page roots by index led by kind, objects", () => {
    const capsules = attachmentCapsules({
      inflate: proof(INFLATE_CLAIM_FIELDS, 100),
      roots: [
        { ...proof(PAGE_LEAF_FIELDS, 200), isNode: true },
        { ...proof(PAGE_LEAF_FIELDS, 300), isNode: false },
      ],
      objects: proof(OBJECTS_CLAIM_FIELDS, 400),
    })
    expect(capsules.map((c) => c.slot)).toEqual([
      ATTACHMENT_CAPSULE_BASE,
      ATTACHMENT_CAPSULE_BASE + 1,
      ATTACHMENT_CAPSULE_BASE + 2,
      ATTACHMENT_CAPSULE_BASE + 1 + MAX_PAGE_ROOTS,
    ])
    expect(capsules[0].fields).toHaveLength(INFLATE_CLAIM_FIELDS + LEAF_PROOF_SIZE)
    expect(capsules[1].fields).toHaveLength(1 + PAGE_LEAF_FIELDS + LEAF_PROOF_SIZE)
    expect(BigInt(capsules[1].fields[0])).toBe(1n)
    expect(BigInt(capsules[2].fields[0])).toBe(0n)
    expect(capsules[2].fields[1]).toBe(proof(PAGE_LEAF_FIELDS, 300).publicInputs[0])
    expect(capsules[3].fields.slice(0, 2)).toEqual(["0x190", "0x191"])
  })

  it("refuses the four-field objects claim while the escrow still uses the unbound path", () => {
    // circuitArchive.test.ts ties BOUND_OBJECTS_CLAIM_FIELDS to the archived objects ABI.
    // This is a temporary fail-closed boundary: replace this refusal with bound-path coverage
    // when the body fold, capsule reader and finalizer migrate together.
    expect(() =>
      attachmentCapsules({
        inflate: proof(INFLATE_CLAIM_FIELDS, 1),
        roots: [{ ...proof(PAGE_LEAF_FIELDS, 2), isNode: false }],
        objects: proof(BOUND_OBJECTS_CLAIM_FIELDS, 3),
      }),
    ).toThrow(`objects publishes ${BOUND_OBJECTS_CLAIM_FIELDS} fields, not ${OBJECTS_CLAIM_FIELDS}`)
  })

  it("refuses a lane whose claim is the wrong width, and more roots than the escrow verifies", () => {
    expect(() =>
      attachmentCapsules({
        inflate: proof(INFLATE_CLAIM_FIELDS + 1, 1),
        roots: [{ ...proof(PAGE_LEAF_FIELDS, 2), isNode: false }],
        objects: proof(OBJECTS_CLAIM_FIELDS, 3),
      }),
    ).toThrow(`inflate publishes ${INFLATE_CLAIM_FIELDS + 1} fields, not ${INFLATE_CLAIM_FIELDS}`)
    expect(() =>
      attachmentCapsules({
        inflate: proof(INFLATE_CLAIM_FIELDS, 1),
        roots: Array.from({ length: MAX_PAGE_ROOTS + 1 }, () => ({
          ...proof(PAGE_LEAF_FIELDS, 2),
          isNode: false,
        })),
        objects: proof(OBJECTS_CLAIM_FIELDS, 3),
      }),
    ).toThrow(new RegExp(`the escrow verifies ${MAX_PAGE_ROOTS}`))
  })
})

describe("planLeaves at the part header", () => {
  const part =
    `--b\r\nContent-Type: application/pdf; name="invoice.pdf"\r\n` +
    `Content-Disposition: attachment; filename="invoice.pdf"\r\nContent-Transfer-Encoding: `
  const lines = Buffer.from(bytes(20_000))
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n")

  /** A cover of `n` bytes, then the part, so the sweep's 64-byte cut lands wherever `n` puts it. */
  const mixed = (n: number) =>
    new Uint8Array(
      Buffer.from(`${"x".repeat(n)}\r\n${part}base64\r\n\r\n${lines}\r\n--b--\r\n`, "latin1"),
    )

  it("cuts the sweep at the payload's first byte, never inside the header's own base64", () => {
    // Every residue of the cut against the header: the base64 leaf starts at or past the payload,
    // with a head skip a partial quartet and a break can make, whatever the cover's length.
    for (let n = 0; n < 128; n++) {
      const body = mixed(n)
      const plan = planLeaves(body)
      const first = plan.chunks.find((c) => c.kind === "base64")!
      const origin = body.indexOf(0x0d, body.indexOf(0x0d, part.length)) + 4
      const payload = Buffer.from(body).indexOf("base64\r\n\r\n") + 10
      expect(first.start, `cover ${n}`).toBeGreaterThanOrEqual(payload)
      expect(first.start - payload, `cover ${n}`).toBeLessThan(64)
      expect(first.headSkip!, `cover ${n}`).toBeLessThanOrEqual(HEAD_SKIP_MAX)
      expect(origin).toBeGreaterThan(0)
      expect(decodedOrigin(body, first)).toBeLessThan(64)
    }
  })

  it("names a chunk that starts before its payload", () => {
    const body = mixed(0)
    const word = Buffer.from(body).indexOf("base64\r\n\r\n")
    expect(() => headSkipAt(body, word + 2)).toThrow(/before its payload/)
  })
})

describe("planLeaves around a content stream", () => {
  /** A PDF whose page content stream sits `before` bytes of filler into the file. */
  function pdfWithStreamAt(before: number): Uint8Array {
    const content = deflateSync(
      Buffer.from("BT /F1 12 Tf (Total EUR 12.00) Tj ET\n".repeat(60), "latin1"),
    )
    const objects = [
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 6 0 R>>",
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      `<</Type/Filler/Note(${"y".repeat(before)})>>`,
      `<</Length ${content.length}/Filter/FlateDecode>>\nstream\n${content.toString(
        "latin1",
      )}\nendstream`,
      `<</Type/Filler/Note(${"z".repeat(30_000)})>>`,
    ]
    let out = "%PDF-1.4\n"
    const offsets: number[] = []
    objects.forEach((o, i) => {
      offsets.push(out.length)
      out += `${i + 1} 0 obj\n${o}\nendobj\n`
    })
    const xref = out.length
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`
    out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
    return new Uint8Array(Buffer.from(out, "latin1"))
  }
  const wrap = (pdf: Uint8Array) =>
    new Uint8Array(
      Buffer.from(
        `Content-Transfer-Encoding: base64\r\n\r\n${Buffer.from(pdf)
          .toString("base64")
          .match(/.{1,76}/g)!
          .join("\r\n")}\r\n--b--\r\n`,
        "latin1",
      ),
    )

  it("moves a cut that would split the stream back, so one leaf decodes it whole", async () => {
    // Filler that puts the stream across the first base64 chunk's natural end.
    const decodedCut = Math.floor((B64_CHUNK_BYTES / 4) * 3)
    const pdf = pdfWithStreamAt(decodedCut - 600)
    const { streams } = await contentStreams(pdf)
    expect(streams).toHaveLength(1)
    const body = wrap(pdf)
    const plan = planLeaves(body)
    const first = plan.chunks.find((c) => c.kind === "base64")!
    expect(first.len).toBeLessThan(B64_CHUNK_BYTES)
    expect(first.len % 64).toBe(0)
    const at = locateDecoded(body, plan, streams[0].span.offset, streams[0].span.len)
    if ("refusal" in at) throw new Error(at.refusal)
    expect(at.chunk.index).toBe(first.index + 1)
  })

  it("leaves a cut alone where no stream is under it", async () => {
    const pdf = pdfWithStreamAt(100)
    const plan = planLeaves(wrap(pdf))
    const first = plan.chunks.find((c) => c.kind === "base64")!
    expect(first.len).toBe(B64_CHUNK_BYTES - (B64_CHUNK_BYTES % 64))
  })
})

describe("locateDecoded", () => {
  /** A MIME part head that ends in the blank line, then the payload at 76 columns, then a tail. */
  function mimeBody(payload: Uint8Array): Uint8Array {
    const head = Buffer.from(
      `Content-Type: application/pdf; name="invoice.pdf"\r\n` +
        `Content-Disposition: attachment; filename="invoice.pdf"\r\n` +
        `Content-Transfer-Encoding: base64\r\n\r\n`,
      "latin1",
    )
    const lines = Buffer.from(payload)
      .toString("base64")
      .match(/.{1,76}/g)!
      .join("\r\n")
    return new Uint8Array(Buffer.concat([head, Buffer.from(`${lines}\r\n--b--\r\n`, "latin1")]))
  }
  const payload = Uint8Array.from({ length: 30_000 }, (_, i) => (i * 7 + 3) % 256)
  const body = mimeBody(payload)
  const plan = planLeaves(body)

  it("names the chunk and the offset in its decoded bytes, which decode to the attachment's", () => {
    const at = locateDecoded(body, plan, 12_000, 1_500)
    if ("refusal" in at) throw new Error(at.refusal)
    expect(at.chunk.kind).toBe("base64")
    const { chunk } = at
    const own = Buffer.from(
      body.subarray(chunk.start + (chunk.headSkip ?? 0), chunk.start + chunk.len),
    )
      .toString("latin1")
      .replace(/\r|\n/g, "")
    const decoded = Buffer.from(own.slice(0, own.length - (own.length % 4)), "base64")
    expect(
      Buffer.from(decoded.subarray(at.decodedOffset, at.decodedOffset + at.decodedLen)),
    ).toEqual(Buffer.from(payload.subarray(12_000, 13_500)))
  })

  it("starts decoding a few bytes into the attachment, where the sweep's last block ends", () => {
    const first = plan.chunks.find((c) => c.kind === "base64")!
    expect(decodedOrigin(body, first)).toBeLessThan(64)
    const head = locateDecoded(body, plan, 0, 16)
    expect("refusal" in head && head.refusal).toMatch(/swept head/)
  })

  it("refuses a window wider than the stream window or across two chunks", () => {
    expect("refusal" in locateDecoded(body, plan, 1_000, STREAM_WINDOW + 1)).toBe(true)
    const first = plan.chunks.find((c) => c.kind === "base64")!
    const edge = decodedOrigin(body, first) + decodedLength(body, first) - 8
    expect("refusal" in locateDecoded(body, plan, edge, 16)).toBe(true)
  })
})

describe("leafWindow", () => {
  it("is the chunk with its neighbours' bytes on both sides", () => {
    const body = bytes(CHUNK_BYTES * 2)
    const plan = planLeaves(body)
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
    const window = leafWindow(body, planLeaves(body).chunks[0])
    expect(Array.from(window.subarray(0, HALO_BACK))).toEqual(new Array(HALO_BACK).fill(0))
    expect(Array.from(window.subarray(HALO_BACK + 100, HALO_BACK + 100 + HALO_FWD))).toEqual(
      new Array(HALO_FWD).fill(0),
    )
  })

  it("is wider for a base64 leaf, and pads the tail no reader touches with an admitted byte", () => {
    const body = attachmentBody(0, B64_CHUNK_BYTES, 500)
    const chunk = planLeaves(body).chunks[0]
    expect(chunk.kind).toBe("base64")
    const window = leafWindow(body, chunk)
    expect(window).toHaveLength(B64_LEAF_WINDOW)
    // Everything from the chunk's first byte on is admitted, which is what the circuit asserts.
    for (let i = HALO_BACK; i < B64_LEAF_WINDOW; i++) expect(admitted(window[i])).toBe(true)
    expect(window[HALO_BACK + chunk.len + HALO_FWD]).toBe(BASE64_PAD)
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
    // The currency mask is three bits, so it carries a set of them rather than the index.
    const sample = fields.map((f, i) => (BOOLS.has(i) ? "0x1" : i === CURRENCY_START ? "0x5" : f))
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
    expect(foldFailure({ ...left, kind: KIND_FINAL }, right)).toMatch(
      /left range cannot be the final/,
    )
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
      leaf(2, { byteLen: 7, kind: KIND_FINAL, bodyDigest: ["0x7", "0x8"] }),
    ])
    expect(whole.chunkCount).toBe(3)
    expect(whole.byteLen).toBe(CHUNK_BYTES * 2 + 7)
    expect(whole.candCount).toBe(3)
    // Amounts are ordered as numbers, so the larger wins wherever it sits.
    expect(whole.maxMinor).toBe("0x9")
    expect(whole.kind).toBe(KIND_FINAL)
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
    leafB64: { fields: ["0xcc", "0xcd"], hash: "0xc0" },
  }
  const at = (capsules: ReturnType<typeof invoiceCapsules>, slot: number) =>
    capsules.find((c) => c.slot === slot)

  it("carries the leaf keys in the order LeafKeys names them, then four zero attachment keys", () => {
    const capsules = invoiceCapsules([leafOf(0)], keys)
    const fields = at(capsules, KEYS_CAPSULE_SLOT)?.fields ?? []
    expect(fields.slice(0, 6)).toEqual(["0xaa", "0xab", "0xbb", "0xbc", "0xcc", "0xcd"])
    expect(fields).toHaveLength(6 + 4 * VKEY_SIZE)
    expect(fields.slice(6).every((f) => BigInt(f) === 0n)).toBe(true)
  })

  // The fold calls' widths are the set bits of the count, so every slot is a leaf: one capsule a
  // leaf at its index, and nothing repeated into a spare slot.
  it("lays one capsule per leaf at the leaf's index, with no padding", () => {
    const leaves = Array.from({ length: MAX_INVOICE_LEAVES }, (_, i) => leafOf(i))
    const capsules = invoiceCapsules(leaves, keys)
    expect(capsules).toHaveLength(1 + MAX_INVOICE_LEAVES)
    for (let i = 0; i < MAX_INVOICE_LEAVES; i++) {
      expect(BigInt(at(capsules, SLOT_CAPSULE_BASE + i)!.fields[0])).toBe(BigInt(i))
    }
    expect(invoiceCapsules([leafOf(0), leafOf(1), leafOf(2)], keys)).toHaveLength(4)
  })

  it("refuses an invoice with no leaf", () => {
    expect(() => invoiceCapsules([], keys)).toThrow(/no leaf/)
  })
})

describe("the head skip of a base64 chunk", () => {
  // A part: a header line the alphabet refuses, a blank line, then payload in 76-column lines.
  const text = (s: string) => new TextEncoder().encode(s)
  const header = "Content-Transfer-Encoding: base64\r\n\r\n"
  const line =
    "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3".slice(0, 76)
  const body = text(header + line + "\r\n" + line + "\r\n" + line + "\r\n")
  const payload = header.length

  it("is zero at the run's origin and at any quartet boundary", () => {
    expect(headSkipAt(body, payload)).toBe(0)
    expect(headSkipAt(body, payload + 4)).toBe(0)
    expect(headSkipAt(body, payload + 76)).toBe(0)
  })

  it("is what remains of the quartet the previous chunk opened", () => {
    expect(headSkipAt(body, payload + 1)).toBe(3)
    expect(headSkipAt(body, payload + 2)).toBe(2)
    expect(headSkipAt(body, payload + 3)).toBe(1)
  })

  it("counts a line break inside the partial quartet, and not toward the phase", () => {
    // 76 payload characters make 19 quartets, so the break sits on a boundary: skip 0 past it.
    expect(headSkipAt(body, payload + 76)).toBe(0)
    // Two characters into the second line: two payload characters remain, no break among them.
    expect(headSkipAt(body, payload + 78 + 2)).toBe(2)
    // A line of 73 payload characters leaves a quartet one in: the break and three characters are
    // skipped, which is the leaf's HEAD_SKIP_MAX.
    const ragged = text(header + line.slice(0, 73) + "\r\n" + line + "\r\n")
    expect(headSkipAt(ragged, payload + 73)).toBe(5)
  })
})
