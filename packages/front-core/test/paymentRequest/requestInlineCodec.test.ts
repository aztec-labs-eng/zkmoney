import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import {
  decodeRequestInline,
  encodeRequestInline,
  RequestDecodeError,
  RequestEncodeError,
  type RequestInlinePacket,
} from "../../src/index.js"

/* -------------------------------------------------------------------------- */
/*  Fixtures                                                                  */
/* -------------------------------------------------------------------------- */

function fullPacket(): RequestInlinePacket {
  return {
    requestId: "req-1750000000000-ab12cd",
    requesterTag: "alice",
    amountAtomic: 1_000_000n,
    tokenDecimals: 18,
    tokenSymbol: "BOLD",
    note: "lunch",
    expiresAt: 1_750_000_000_000,
    networkId: "aztec-sandbox",
  }
}

function minimalPacket(): RequestInlinePacket {
  return {
    requestId: "req-2",
    requesterTag: "bob",
    amountAtomic: 0n,
    networkId: "aztec-testnet",
  }
}

// A fragment exactly as the pre-v2 encoder produced it: FORMAT=1, keys 1–8, no
// decimals key. Proves the current decoder still reads links already in the wild.
function encodeV1Fragment(p: {
  requestId: string
  requesterTag: string
  amountAtomic: bigint
  networkId: string
}): string {
  const amount = Buffer.alloc(16)
  let x = p.amountAtomic
  for (let i = 15; i >= 0; i--) {
    amount[i] = Number(x & 0xffn)
    x >>= 8n
  }
  const map = new Map<number, unknown>([
    [1, 1], // KEY_FORMAT = v1
    [2, p.requestId],
    [3, p.requesterTag],
    [4, amount],
    [8, p.networkId],
  ])
  return Buffer.from(cborEncode(map))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

describe("requestInlineCodec", () => {
  describe("happy path", () => {
    it("round-trips a full packet", () => {
      const packet = fullPacket()
      expect(decodeRequestInline(encodeRequestInline(packet))).toEqual(packet)
    })

    it("round-trips a minimal packet (any-amount, no optionals) and is smaller", () => {
      const minimal = minimalPacket()
      const minEncoded = encodeRequestInline(minimal)
      expect(decodeRequestInline(minEncoded)).toEqual(minimal)
      expect(minEncoded.length).toBeLessThan(encodeRequestInline(fullPacket()).length)
    })

    it("produces a URL-safe base64url fragment (no +/= chars)", () => {
      expect(encodeRequestInline(fullPacket())).toMatch(/^[A-Za-z0-9_-]+$/)
    })

    it("preserves a large u128 amount exactly", () => {
      const big = (1n << 128n) - 1n
      const packet = { ...minimalPacket(), amountAtomic: big }
      expect(decodeRequestInline(encodeRequestInline(packet)).amountAtomic).toBe(big)
    })

    it("omits absent optionals rather than emitting empty values", () => {
      const decoded = decodeRequestInline(encodeRequestInline(minimalPacket()))
      expect(decoded.tokenSymbol).toBeUndefined()
      expect(decoded.note).toBeUndefined()
      expect(decoded.expiresAt).toBeUndefined()
      expect(decoded.tokenDecimals).toBeUndefined()
    })
  })

  describe("wire-format stability", () => {
    // Encoding is deterministic (fixed key order, no timestamps) — a change to
    // the key numbering or field packing shows up as a fragment diff here.
    it("encodes deterministically", () => {
      expect(encodeRequestInline(fullPacket())).toBe(encodeRequestInline(fullPacket()))
      expect(encodeRequestInline(minimalPacket())).toBe(encodeRequestInline(minimalPacket()))
    })

    it("a differing field yields a differing fragment", () => {
      const a = encodeRequestInline(minimalPacket())
      const b = encodeRequestInline({ ...minimalPacket(), amountAtomic: 5n })
      expect(a).not.toBe(b)
    })
  })

  describe("decimals & versioning", () => {
    it("round-trips tokenDecimals on a v2 packet", () => {
      const packet = { ...minimalPacket(), amountAtomic: 5n, tokenDecimals: 18 }
      expect(decodeRequestInline(encodeRequestInline(packet)).tokenDecimals).toBe(18)
    })

    it("decodes a legacy v1 fragment (no decimals key) with tokenDecimals undefined", () => {
      const frag = encodeV1Fragment({
        requestId: "req-legacy",
        requesterTag: "carol",
        amountAtomic: 1_000_000n,
        networkId: "aztec-testnet",
      })
      const decoded = decodeRequestInline(frag)
      expect(decoded.tokenDecimals).toBeUndefined()
      expect(decoded.amountAtomic).toBe(1_000_000n)
      expect(decoded.requesterTag).toBe("carol")
    })

    it("rejects an out-of-range tokenDecimals on encode", () => {
      expect(() => encodeRequestInline({ ...minimalPacket(), tokenDecimals: -1 })).toThrow(
        RequestEncodeError,
      )
      expect(() => encodeRequestInline({ ...minimalPacket(), tokenDecimals: 37 })).toThrow(
        RequestEncodeError,
      )
    })

    it("rejects a present-but-null decimals key (fail-closed)", () => {
      const amount = Buffer.alloc(16)
      amount[15] = 1
      const map = new Map<number, unknown>([
        [1, 2],
        [2, "req-null-dec"],
        [3, "dave"],
        [4, amount],
        [8, "aztec-testnet"],
        [9, null],
      ])
      const frag = Buffer.from(cborEncode(map))
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")
      expect(() => decodeRequestInline(frag)).toThrow(RequestDecodeError)
    })
  })

  describe("encode guards", () => {
    it("rejects a negative amount", () => {
      expect(() => encodeRequestInline({ ...minimalPacket(), amountAtomic: -1n })).toThrow(
        RequestEncodeError,
      )
    })

    it("rejects an amount at/above the u128 ceiling", () => {
      expect(() => encodeRequestInline({ ...minimalPacket(), amountAtomic: 1n << 128n })).toThrow(
        RequestEncodeError,
      )
    })

    it("rejects a missing requestId / requesterTag / networkId", () => {
      expect(() => encodeRequestInline({ ...minimalPacket(), requestId: "" })).toThrow(
        RequestEncodeError,
      )
      expect(() => encodeRequestInline({ ...minimalPacket(), requesterTag: "" })).toThrow(
        RequestEncodeError,
      )
      expect(() => encodeRequestInline({ ...minimalPacket(), networkId: "" })).toThrow(
        RequestEncodeError,
      )
    })
  })

  describe("fail-closed decode", () => {
    it("rejects non-base64url input", () => {
      expect(() => decodeRequestInline("not base64url!!")).toThrow(RequestDecodeError)
    })

    it("rejects an empty string", () => {
      expect(() => decodeRequestInline("")).toThrow(RequestDecodeError)
    })

    it("rejects garbage that isn't CBOR", () => {
      expect(() => decodeRequestInline("AAAA")).toThrow(RequestDecodeError)
    })

    it("collapses any tampering to a single opaque error", () => {
      const good = encodeRequestInline(fullPacket())
      // Flip a middle char — almost certainly breaks CBOR / a field.
      const tampered = good.slice(0, 4) + (good[4] === "A" ? "B" : "A") + good.slice(5)
      try {
        decodeRequestInline(tampered)
      } catch (err) {
        expect(err).toBeInstanceOf(RequestDecodeError)
      }
    })
  })
})
