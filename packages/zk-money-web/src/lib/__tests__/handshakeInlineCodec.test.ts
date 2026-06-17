import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { getAddress, hexToBytes } from "viem"
import {
  decodeInline,
  HandshakeDecodeError,
  isSupportedConnectVersion,
  type HandshakeInlinePacket,
} from "../handshakeInlineCodec"

/**
 * The webapp codec is DECODE-ONLY, so these tests synthesize wire inputs with
 * cbor-x's `encode` (a test-only dependency) to exercise the decode paths and
 * every fail-closed branch. The cross-codec wire-format lock lives in the
 * companion golden-vector test.
 */

const KEY = {
  format: 1,
  chain: 2,
  kind: 3,
  xmtp: 4,
  uuid: 5,
  stealth: 6,
  l2: 7,
  time: 8,
} as const

const XMTP_BYTES = hexToBytes("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed")
const STEALTH_BYTES = hexToBytes("0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359")
const UUID_BYTES = hexToBytes("0x0123456789ab4def8123456789abcdef")
const L2_BYTES = hexToBytes("0x0c1d2e3f405162738495a6b7c8d9eafb0c1d2e3f405162738495a6b7c8d9eafb")

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Encode a CBOR map (numeric keys) to a base64url token, the webapp's wire shape. */
function enc(entries: [number, unknown][]): string {
  return toBase64Url(cborEncode(new Map(entries)))
}

function fullMap(): [number, unknown][] {
  return [
    [KEY.format, 1],
    [KEY.chain, 1], // testnet
    [KEY.kind, 0],
    [KEY.xmtp, XMTP_BYTES],
    [KEY.uuid, UUID_BYTES],
    [KEY.stealth, STEALTH_BYTES],
    [KEY.l2, L2_BYTES],
    [KEY.time, 1_750_000_000_000],
  ]
}

describe("decodeInline — happy paths", () => {
  it("decodes a full packet with all fields", () => {
    const packet = decodeInline(enc(fullMap()))
    expect(packet).toEqual<HandshakeInlinePacket>({
      version: "1.0:testnet",
      kind: "handshake",
      xmtpHandle: getAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"),
      uuid: "01234567-89ab-4def-8123-456789abcdef",
      stealthAddress: getAddress("0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"),
      l2Address: "0x0c1d2e3f405162738495a6b7c8d9eafb0c1d2e3f405162738495a6b7c8d9eafb",
      time: 1_750_000_000_000,
    })
  })

  it("decodes a minimal packet (required fields only)", () => {
    const packet = decodeInline(
      enc([
        [KEY.format, 1],
        [KEY.chain, 2], // mainnet
        [KEY.kind, 0],
        [KEY.xmtp, XMTP_BYTES],
        [KEY.uuid, UUID_BYTES],
      ]),
    )
    expect(packet.version).toBe("1.0:mainnet")
    expect(packet.stealthAddress).toBeUndefined()
    expect(packet.l2Address).toBeUndefined()
    expect(packet.time).toBeUndefined()
  })

  it("returns an EIP-55 checksummed stealthAddress", () => {
    const packet = decodeInline(enc(fullMap()))
    expect(packet.stealthAddress).toBe(getAddress("0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"))
  })
})

describe("decodeInline — fail-closed", () => {
  it("rejects an unknown CBOR map key", () => {
    expect(() => decodeInline(enc([...fullMap(), [99, 1]]))).toThrow(HandshakeDecodeError)
  })

  it("rejects unknown format / chain / kind integers", () => {
    expect(() => decodeInline(enc([[KEY.format, 7], ...fullMap().slice(1)]))).toThrow(HandshakeDecodeError)
    expect(() => decodeInline(enc([fullMap()[0], [KEY.chain, 9], ...fullMap().slice(2)]))).toThrow(
      HandshakeDecodeError,
    )
    expect(() =>
      decodeInline(enc([fullMap()[0], fullMap()[1], [KEY.kind, 5], ...fullMap().slice(3)])),
    ).toThrow(HandshakeDecodeError)
  })

  it("rejects a missing required field", () => {
    // Drop the uuid (index 4 in fullMap()).
    const without = fullMap().filter(([k]) => k !== KEY.uuid)
    expect(() => decodeInline(enc(without))).toThrow(HandshakeDecodeError)
  })

  it("rejects wrong byte length for xmtp / stealth (≠20) and l2 (≠32)", () => {
    expect(() => decodeInline(enc([fullMap()[0], fullMap()[1], fullMap()[2], [KEY.xmtp, new Uint8Array(19)], ...fullMap().slice(4)]))).toThrow(HandshakeDecodeError)
    const badStealth = fullMap().map((e) => (e[0] === KEY.stealth ? [KEY.stealth, new Uint8Array(21)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(badStealth))).toThrow(HandshakeDecodeError)
    const badL2 = fullMap().map((e) => (e[0] === KEY.l2 ? [KEY.l2, new Uint8Array(31)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(badL2))).toThrow(HandshakeDecodeError)
  })

  it("rejects all-zero stealth or l2 address", () => {
    const zeroStealth = fullMap().map((e) => (e[0] === KEY.stealth ? [KEY.stealth, new Uint8Array(20)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(zeroStealth))).toThrow(HandshakeDecodeError)
    const zeroL2 = fullMap().map((e) => (e[0] === KEY.l2 ? [KEY.l2, new Uint8Array(32)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(zeroL2))).toThrow(HandshakeDecodeError)
  })

  it("rejects an l2Address at/above the BN254 field modulus", () => {
    const atOrAbove = fullMap().map((e) => (e[0] === KEY.l2 ? [KEY.l2, new Uint8Array(32).fill(0xff)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(atOrAbove))).toThrow(HandshakeDecodeError)
  })

  it("rejects an oversized payload (DoS guard) before CBOR parsing", () => {
    const huge = fullMap().map((e) => (e[0] === KEY.time ? [KEY.time, "x".repeat(2000)] : e)) as [number, unknown][]
    expect(() => decodeInline(enc(huge))).toThrow(HandshakeDecodeError)
  })

  it("rejects malformed base64url (out-of-charset, empty)", () => {
    expect(() => decodeInline("!!not base64url!!")).toThrow(HandshakeDecodeError)
    expect(() => decodeInline("")).toThrow(HandshakeDecodeError)
    expect(() => decodeInline("has.dot")).toThrow(HandshakeDecodeError)
  })

  it("rejects valid base64url that is not CBOR / is truncated", () => {
    expect(() => decodeInline("AAAA")).toThrow(HandshakeDecodeError)
    const good = enc(fullMap())
    expect(() => decodeInline(good.slice(0, good.length - 4))).toThrow(HandshakeDecodeError)
  })
})

describe("isSupportedConnectVersion (format only)", () => {
  it("gates on the format part", () => {
    expect(isSupportedConnectVersion("1.0:testnet")).toBe(true)
    expect(isSupportedConnectVersion("1.0:sandbox")).toBe(true)
    expect(isSupportedConnectVersion("2.0:testnet")).toBe(false)
    expect(isSupportedConnectVersion("")).toBe(false)
  })
})
