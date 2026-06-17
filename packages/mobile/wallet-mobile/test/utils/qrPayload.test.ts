import { describe, expect, it } from "vitest"
import {
  buildHandshakeLink,
  parseConnectLink,
  parseUserTagFromQRPayload,
} from "../../src/utils/qrPayload"

// A base64url(CBOR) packet fragment as produced by the front-core codec: one
// dot-free, `#`-free token drawn from the base64url alphabet.
const PACKET = "owEBAgEDAEQ1quYFT3vqdQ-Quux42AAA-_BBB"

describe("buildHandshakeLink", () => {
  it("builds `{name}.zk.money/connect#<packet>` with the packet in the fragment", () => {
    expect(buildHandshakeLink("alice", PACKET)).toBe(`alice.zk.money/connect#${PACKET}`)
  })

  it("collapses to a name-less host when no name is given (forward-compat)", () => {
    expect(buildHandshakeLink(undefined, PACKET)).toBe(`zk.money/connect#${PACKET}`)
  })
})

describe("parseConnectLink", () => {
  it("round-trips packet + name through build → parse", () => {
    const link = buildHandshakeLink("alice", PACKET)
    expect(parseConnectLink(link)).toEqual({ name: "alice", packet: PACKET })
  })

  it("round-trips the name-less form (no `name` key in the result)", () => {
    const link = buildHandshakeLink(undefined, PACKET)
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
    const link = buildHandshakeLink("bob", PACKET)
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
})

describe("dispatch ordering safety (connect vs. legacy bare-tag parser)", () => {
  it("a /connect#… link IS parsed by parseConnectLink and is NOT a bare tag for the caller", () => {
    const link = buildHandshakeLink("alice", PACKET)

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
