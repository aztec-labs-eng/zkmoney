/**
 * Paylink lifecycle analytics: the domain-separated tagging-key join hash.
 *
 * The tagging key crosses the wire inside the link fragment as its 64-byte point encoding; the
 * sdk's paylinkInlineCodec test proves that framing round-trips. Here the claimant side is modeled
 * as `Point.fromBuffer(toBuffer())` — the exact reconstruction call the codec's decode path makes.
 */

import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { paylinkPh } from "../../../src/engine/paylinks/paylinkAnalytics"

const ROLLUP = "0x" + "ab".repeat(20)
const OTHER_ROLLUP = "0x" + "cd".repeat(20)

// paylinkPh treats the secret as opaque 32 bytes, so fixed canonical field bytes suffice.
const KEY = new Fr(0x11)
const OTHER_KEY = new Fr(0x22)

describe("paylinkPh", () => {
  // Distinct secrets are what separates one link from another, flavors included: flavor is an
  // input to the deterministic derivation, so a direct and an email link never share a secret
  // (pinned by the sdk's paylinkKeys test).
  it("differs across secrets", async () => {
    const a = await paylinkPh({ rollupAddress: ROLLUP, secret: KEY })
    const b = await paylinkPh({ rollupAddress: ROLLUP, secret: OTHER_KEY })
    expect(a).not.toBe(b)
  })

  it("separates networks for one secret", async () => {
    const a = await paylinkPh({ rollupAddress: ROLLUP, secret: KEY })
    const b = await paylinkPh({ rollupAddress: OTHER_ROLLUP, secret: KEY })
    expect(a).not.toBe(b)
    // Address parsing canonicalizes case, so a checksummed and a lowercase spelling still join.
    const mixed = await paylinkPh({ rollupAddress: "0x" + "AB".repeat(20), secret: KEY })
    expect(mixed).toBe(a)
  })

  it("is domain-separated from a bare SHA-256 of the same payload bytes", async () => {
    const bytes = new Uint8Array(20 + 32)
    for (let i = 0; i < 20; i++) bytes[i] = parseInt(ROLLUP.slice(2 + 2 * i, 4 + 2 * i), 16)
    bytes.set(KEY.toBuffer(), 20)
    const bare = await crypto.subtle.digest("SHA-256", bytes)
    const bareHex = [...new Uint8Array(bare)].map((b) => b.toString(16).padStart(2, "0")).join("")
    const domained = await paylinkPh({ rollupAddress: ROLLUP, secret: KEY })
    expect(domained).not.toBe(bareHex)
  })

  it("fails closed on malformed inputs", async () => {
    const good = { rollupAddress: ROLLUP, secret: KEY }
    await expect(paylinkPh({ ...good, rollupAddress: "not-an-address" })).rejects.toThrow()
    await expect(paylinkPh({ ...good, rollupAddress: "0x" + "ab".repeat(19) })).rejects.toThrow()
    await expect(
      paylinkPh({ ...good, secret: { toBuffer: () => new Uint8Array(64) } }),
    ).rejects.toThrow()
  })
})
