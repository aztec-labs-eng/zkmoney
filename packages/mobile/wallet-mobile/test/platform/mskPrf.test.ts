import { describe, expect, it, vi } from "vitest"

// Minimal Fr: fromBufferReduce passes bytes through so tests can assert the
// exact derivation input. Mirrors the mock in MobileAlphaAuthService.cache.test.ts.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    constructor(public readonly bytes: Uint8Array) {}
    static fromBufferReduce(buf: Buffer | Uint8Array): Fr {
      return new Fr(new Uint8Array(buf))
    }
    toBuffer(): Buffer {
      return Buffer.from(this.bytes)
    }
    toString(): string {
      return "0x" + Buffer.from(this.bytes).toString("hex")
    }
  }
  return { Fr }
})

import { createHash } from "node:crypto"
import {
  MSK_PRF_SALT,
  MSK_PRF_SALT_LABEL,
  decodePrfFirstOutput,
  deriveMskFromPrfOutput,
} from "../../src/platform/passkey/mskPrf"

describe("MSK_PRF_SALT", () => {
  it("is the canonical 32-byte input: SHA-256 of the frozen v1 label", () => {
    // Canonicalization per prf-compat's canonicalPrfInput — WebAuthn-L3 PRF
    // inputs SHOULD be exactly 32 bytes. Changing either the label or the
    // precomputed bytes derives different wallets for every passkey.
    expect(MSK_PRF_SALT_LABEL).toBe("obsidion.wallet.msk.prf.salt.v1")
    const expected = createHash("sha256").update(MSK_PRF_SALT_LABEL, "utf8").digest()
    expect(Buffer.from(MSK_PRF_SALT).equals(expected)).toBe(true)
    expect(MSK_PRF_SALT.length).toBe(32)
  })
})

describe("decodePrfFirstOutput", () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252])

  it("returns undefined for absent or empty values", () => {
    expect(decodePrfFirstOutput(undefined)).toBeUndefined()
    expect(decodePrfFirstOutput(null)).toBeUndefined()
    expect(decodePrfFirstOutput("")).toBeUndefined()
    expect(decodePrfFirstOutput(new Uint8Array(0))).toBeUndefined()
    expect(decodePrfFirstOutput([])).toBeUndefined()
    expect(decodePrfFirstOutput({})).toBeUndefined()
  })

  it("passes a Uint8Array through", () => {
    expect(decodePrfFirstOutput(bytes)).toEqual(bytes)
  })

  it("decodes an ArrayBuffer", () => {
    expect(decodePrfFirstOutput(bytes.buffer.slice(0))).toEqual(bytes)
  })

  it("decodes a number[]", () => {
    expect(decodePrfFirstOutput(Array.from(bytes))).toEqual(bytes)
  })

  it("decodes a standard-base64 string (Swift Data JSON encoding)", () => {
    expect(decodePrfFirstOutput(Buffer.from(bytes).toString("base64"))).toEqual(bytes)
  })

  it("decodes an unpadded base64url string", () => {
    const base64url = Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
    expect(decodePrfFirstOutput(base64url)).toEqual(bytes)
  })

  it('decodes a JSON-serialized Uint8Array ({"0":n,...}), in index order', () => {
    const indexed = JSON.parse(JSON.stringify(Uint8Array.from([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11])))
    expect(decodePrfFirstOutput(indexed)).toEqual(
      Uint8Array.from([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11]),
    )
  })
})

describe("deriveMskFromPrfOutput", () => {
  it("reduces the 32-byte PRF output into the field", () => {
    const prf = new Uint8Array(32).fill(0x42)
    expect(deriveMskFromPrfOutput(prf).toString()).toBe("0x" + "42".repeat(32))
  })

  it("rejects outputs shorter than 32 bytes", () => {
    expect(() => deriveMskFromPrfOutput(new Uint8Array(16))).toThrow("PRF output too short")
  })
})
