import { describe, expect, test } from "vitest"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import {
  CONNECT_FORMAT_VERSION,
  HandshakeDecodeError,
  buildHandshakeLink,
  HANDSHAKE_LINK_BASE_URL,
  decodeInline,
  encodeInline,
  isSupportedConnectVersion,
  parseConnectLink,
  type HandshakeInlinePacket,
} from "../src/handshake.ts"
// The SAME golden vector the front-core codec test reads — the shared drift
// guard. If the bot's mirror diverges from front-core's codec, this fails.
import golden from "../../../front-core/test/handshake/fixtures/inline-golden-vector.json"

// These mirror front-core's link helpers (core/handshake/connectLink.ts)
// and inline codec. Keep them in sync — drift here would mint
// links / packets the app's scanner can't read (or vice-versa).
describe("handshake link helpers (inline)", () => {
  const packet = "owEBAgEDAEQ1quYF-_Quux42AAA-_BBB" // an opaque base64url packet token

  test("buildHandshakeLink → parseConnectLink round-trips on the landing origin", () => {
    const link = buildHandshakeLink(HANDSHAKE_LINK_BASE_URL, packet)
    expect(link).toBe(`${HANDSHAKE_LINK_BASE_URL}/connect#${packet}`)
    expect(parseConnectLink(link)).toBe(packet)
  })

  test("parseConnectLink reads no host label — every zk.money host yields the same packet", () => {
    for (const host of [
      "zk.money",
      "wallet.zk.money",
      "wallet.staging.zk.money",
      "alice.zk.money",
    ]) {
      expect(parseConnectLink(`https://${host}/connect#${packet}`)).toBe(packet)
    }
  })

  test("parseConnectLink tolerates a missing scheme and a leading @", () => {
    expect(parseConnectLink(`wallet.zk.money/connect#${packet}`)).toBe(packet)
    expect(parseConnectLink(`@wallet.zk.money/connect#${packet}`)).toBe(packet)
  })

  test("parseConnectLink rejects unknown paths / non-connect / out-of-charset fragments", () => {
    expect(parseConnectLink(`sandbox-bot.zk.money/legacy#${packet}`)).toBeNull()
    expect(parseConnectLink("sandbox-bot.zk.money")).toBeNull()
    expect(parseConnectLink("x.zk.money/connect#")).toBeNull()
    expect(parseConnectLink("x.zk.money/connect#has.dot")).toBeNull()
    expect(parseConnectLink(`https://evil.com/connect#${packet}`)).toBeNull()
    expect(parseConnectLink("")).toBeNull()
  })

  test("isSupportedConnectVersion gates on the FORMAT part only", () => {
    expect(isSupportedConnectVersion(`${CONNECT_FORMAT_VERSION}:sandbox`)).toBe(true)
    expect(isSupportedConnectVersion("2.0:sandbox")).toBe(false)
    expect(isSupportedConnectVersion("")).toBe(false)
  })
})

describe("handshake inline codec (bot mirror)", () => {
  const packet: HandshakeInlinePacket = {
    version: "1.0:sandbox",
    kind: "handshake",
    xmtpHandle: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    uuid: "01234567-89ab-4def-8123-456789abcdef",
    l2Address: "0x0c1d2e3f405162738495a6b7c8d9eafb0c1d2e3f405162738495a6b7c8d9eafb",
    time: 1_750_000_000_000,
    tag: "sandbox-bot",
  }

  test("encode → decode round-trips a full packet", () => {
    expect(decodeInline(encodeInline(packet))).toEqual(packet)
  })

  test("the bot reads back an inline link it built itself", () => {
    const link = buildHandshakeLink(HANDSHAKE_LINK_BASE_URL, encodeInline(packet))
    const parsed = parseConnectLink(link)
    expect(parsed).not.toBeNull()
    expect(decodeInline(parsed!)).toEqual(packet)
  })

  test("decode fails closed on a tampered packet", () => {
    const good = encodeInline(packet)
    expect(() => decodeInline(good.slice(0, good.length - 4))).toThrow(HandshakeDecodeError)
    expect(() => decodeInline("!!not base64url!!")).toThrow(HandshakeDecodeError)
  })

  test("an out-of-charset tag fails closed — the bot runs no registry cross-check", () => {
    for (const tag of ["Bot", "-bot", "бot", "b".repeat(MAX_TAG_LENGTH + 1)]) {
      expect(() => encodeInline({ ...packet, tag })).toThrow()
    }
  })
})

describe("golden vector (app ↔ bot wire-format lockstep)", () => {
  test("decodeInline(fixture.encoded) deep-equals fixture.packet", () => {
    expect(decodeInline(golden.encoded)).toEqual(golden.packet)
  })

  test("encodeInline(fixture.packet) === fixture.encoded (byte-for-byte with front-core)", () => {
    expect(encodeInline(golden.packet as HandshakeInlinePacket)).toBe(golden.encoded)
  })
})
