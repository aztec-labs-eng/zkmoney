import { describe, expect, it } from "vitest"
import {
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  parseConnectLink,
  parseUserTagFromQRPayload,
} from "../../src/index.js"

// A base64url(CBOR) packet fragment as produced by the inline codec: one
// dot-free, `#`-free token drawn from the base64url alphabet.
const PACKET = "owEBAgEDAEQ1quYFT3vqdQ-Quux42AAA-_BBB"

describe("buildHandshakeLink", () => {
  it("builds `{name}.zk.money/connect#<packet>` with the packet in the fragment", () => {
    expect(buildHandshakeLink(HANDSHAKE_LINK_HOST, "alice", PACKET)).toBe(
      `alice.zk.money/connect#${PACKET}`,
    )
  })

  it("collapses to a name-less host when no name is given (forward-compat)", () => {
    expect(buildHandshakeLink(HANDSHAKE_LINK_HOST, undefined, PACKET)).toBe(
      `zk.money/connect#${PACKET}`,
    )
  })

  it("uses the given host verbatim — but parseConnectLink keeps the zk.money anchor (never loosened)", () => {
    const foreign = buildHandshakeLink("example.test", "alice", PACKET)
    expect(foreign).toBe(`alice.example.test/connect#${PACKET}`)
    expect(parseConnectLink(foreign)).toBeNull()
  })

  it("a zk.money link with a tag round-trips through parseConnectLink", () => {
    const link = buildHandshakeLink("zk.money", "alice", PACKET)
    expect(link).toBe(`alice.zk.money/connect#${PACKET}`)
    expect(parseConnectLink(link)).toEqual({ name: "alice", packet: PACKET })
  })
})

describe("parseConnectLink", () => {
  it("round-trips packet + name through build → parse", () => {
    const link = buildHandshakeLink(HANDSHAKE_LINK_HOST, "alice", PACKET)
    expect(parseConnectLink(link)).toEqual({ name: "alice", packet: PACKET })
  })

  it("round-trips the name-less form (no `name` key in the result)", () => {
    const link = buildHandshakeLink(HANDSHAKE_LINK_HOST, undefined, PACKET)
    expect(parseConnectLink(link)).toEqual({ packet: PACKET })
  })

  it("accepts an explicit https:// scheme", () => {
    expect(parseConnectLink(`https://alice.zk.money/connect#${PACKET}`)).toEqual({
      name: "alice",
      packet: PACKET,
    })
  })

  it("parses a packet fragment fully (no dot-split anymore)", () => {
    // A fragment that happens to contain base64url chars previously split on
    // the first dot; there is no dot in base64url, but assert the whole token
    // survives regardless.
    const link = buildHandshakeLink(HANDSHAKE_LINK_HOST, "bob", PACKET)
    expect(parseConnectLink(link)?.packet).toBe(PACKET)
  })

  it("rejects unknown handshake-style paths", () => {
    expect(parseConnectLink(`alice.zk.money/legacy#${PACKET}`)).toBeNull()
  })

  it("returns null for an empty payload", () => {
    expect(parseConnectLink("")).toBeNull()
  })

  it("returns null for a foreign host", () => {
    expect(parseConnectLink(`https://evil.com/connect#${PACKET}`)).toBeNull()
  })

  it("returns null when the fragment (packet) is missing", () => {
    expect(parseConnectLink(`alice.zk.money/connect`)).toBeNull()
    expect(parseConnectLink(`alice.zk.money/connect#`)).toBeNull()
  })

  it("returns null for an out-of-charset fragment", () => {
    expect(parseConnectLink(`alice.zk.money/connect#bad packet!`)).toBeNull()
    expect(parseConnectLink(`alice.zk.money/connect#has.dot`)).toBeNull()
  })

  it("returns null for a plain user tag link (no /connect path)", () => {
    expect(parseConnectLink("alice.zk.money")).toBeNull()
    expect(parseConnectLink("https://alice.zk.money")).toBeNull()
  })

  it("reads the subdomain label as the tag (the handshake's anti-spoof input)", () => {
    expect(parseConnectLink(`Sharer_1.zk.money/connect#${PACKET}`)?.name).toBe("Sharer_1")
  })
})

describe("dispatch ordering safety (connect vs. legacy bare-tag parser)", () => {
  it("a /connect#… link IS parsed by parseConnectLink and is NOT a bare tag for the caller", () => {
    const link = buildHandshakeLink(HANDSHAKE_LINK_HOST, "alice", PACKET)

    // parseConnectLink wins, recovering the packet.
    expect(parseConnectLink(link)).toEqual({ name: "alice", packet: PACKET })

    // Unknown path payloads are not bare user tags, so the fallback parser
    // will not reinterpret a handshake URL after the connect parser handles it.
    expect(parseUserTagFromQRPayload(link)).toBeNull()
  })

  it("a plain user tag link falls through parseConnectLink to the legacy parser", () => {
    expect(parseConnectLink("alice.zk.money")).toBeNull()
    expect(parseUserTagFromQRPayload("alice.zk.money")).toBe("alice")
  })
})
