import { inflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import {
  CONTENT_SEED,
  contentAbsorb,
  contentCommit,
  decodedCommit,
  fromPublicInputs,
  INFLATE_CLAIM_FIELDS,
  PACK_BYTES,
  toPublicInputs,
  windowCommit,
} from "./claim"
import { toField } from "../tree/field"

/**
 * A content stream the compiled `inflate` bin was executed over, with `span = { 1005, 132 }`, and the
 * `InflateClaim` it returned. The stream is pinned as bytes rather than re-deflated, because zlib's
 * output is not the same across its versions and the claim is over these bytes.
 */
const EXECUTED = {
  stream: Buffer.from(
    "78da658b410ac2301405f739c55b2a587df9494d5d3658a51b11cc05248da04803927a7e515c29cc6e667c50ab9d8616" +
      "848b7202274418d4ac1f9ff91a13482b73849b22aaaf6a63ccd358a0c5d87aed1a9cf2a320e6214158f1cdcfd1fbf68" +
      "06dd76c8ca325ad656d84daf0af0cb99cef18a604bd10724962ef8f9fa80bea05ec87288f",
    "hex",
  ),
  plaintext: [
    "BT",
    "/F1 12 Tf",
    "72 720 Td",
    "(Invoice 0042) Tj",
    "0 -20 Td",
    "(Account 12345678 Sort code 20-00-00) Tj",
    "0 -20 Td",
    "(IBAN DE89370400440532013000) Tj",
    "0 -20 Td",
    "(Total due 1,200.00 GBP) Tj",
    "ET",
    "",
  ].join("\n"),
  claim: {
    compressedCommit: "0x09ea6a02a140fbc683eb620b7ca4228982d2d16b1aed56ebf51e175be38efac4",
    compressedOffset: 1005,
    compressedLen: 132,
    contentCommit: "0x15742eb410796bd742beb9f355435bc0ae740905dd0c788c6652c549c67cbfed",
    closed: true,
  },
}

/** `invoice_commit::tests::ramp`. */
const ramp = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff)

describe("the commitments", () => {
  it("are what the compiled circuit published over the same bytes", () => {
    const { stream, plaintext, claim } = EXECUTED
    expect(stream).toHaveLength(claim.compressedLen)
    expect(inflateSync(stream).toString("latin1")).toBe(plaintext)
    expect(toField(decodedCommit(new Uint8Array(stream), stream.length))).toBe(
      claim.compressedCommit,
    )
    expect(toField(contentCommit(Buffer.from(plaintext, "latin1")))).toBe(claim.contentCommit)
  })

  it("compute window_commit as the Noir crate does", () => {
    // `invoice_commit::tests::agrees_with_pdf_text`, which pins `window_commit(CONTENT_TAG, ramp::<70>(), 45)`.
    expect(windowCommit(0x70646663n, ramp(70), 70, 45)).toBe(
      0x0ea930c2c9892aeface6ae87ccdfbfbe660aa66a2193a6dcfdd034e649b07ccen,
    )
  })

  it("bind the length and the tag", () => {
    const bytes = ramp(4096)
    expect(windowCommit(1n, bytes, 4096, 900)).not.toBe(windowCommit(1n, bytes, 4096, 901))
    expect(windowCommit(1n, bytes, 4096, 900)).not.toBe(windowCommit(2n, bytes, 4096, 900))
  })

  it("chain content_absorb across a cut on a pack boundary", () => {
    // What the page leaves rely on: a chain of absorbs over adjacent windows cut on packs reaches
    // the state one absorb over the whole reaches.
    const whole = ramp(100)
    const one = contentCommit(whole)
    const cut = 2 * PACK_BYTES
    expect(
      contentAbsorb(contentAbsorb(CONTENT_SEED, whole.subarray(0, cut)), whole.subarray(cut)),
    ).toBe(one)
    // Only the bytes below `len` count, not the width given.
    expect(contentAbsorb(CONTENT_SEED, ramp(124), 100)).toBe(one)
  })

  it("do not close a chain cut inside a pack", () => {
    const whole = ramp(100)
    expect(
      contentAbsorb(contentAbsorb(CONTENT_SEED, whole.subarray(0, 50)), whole.subarray(50)),
    ).not.toBe(contentCommit(whole))
  })

  it("bind the plaintext's length and seed", () => {
    const bytes = ramp(64)
    const at40 = contentAbsorb(CONTENT_SEED, bytes, 40)
    bytes[40] = 0
    expect(contentAbsorb(CONTENT_SEED, bytes, 41)).not.toBe(at40)
    expect(contentAbsorb(CONTENT_SEED, bytes, 62)).not.toBe(contentAbsorb(CONTENT_SEED, bytes, 63))
    expect(contentAbsorb(CONTENT_SEED + 1n, bytes, 40)).not.toBe(at40)
    expect(contentAbsorb(CONTENT_SEED, new Uint8Array(0))).toBe(CONTENT_SEED)
  })
})

describe("the claim codec", () => {
  const fields = [toField(7n), toField(1005), toField(1380), toField(9n), toField(1)]

  it("reads the escrow's order and writes it back", () => {
    const claim = fromPublicInputs(fields)
    expect(claim).toEqual({
      compressedCommit: toField(7n),
      compressedOffset: 1005,
      compressedLen: 1380,
      contentCommit: toField(9n),
      closed: true,
    })
    expect(toPublicInputs(claim)).toEqual(fields)
  })

  it("refuses any other width", () => {
    expect(INFLATE_CLAIM_FIELDS).toBe(5)
    expect(() => fromPublicInputs(fields.slice(1))).toThrow(/public inputs/)
  })
})
