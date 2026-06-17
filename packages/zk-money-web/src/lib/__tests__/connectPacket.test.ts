import { describe, it, expect } from "vitest"
import { parseConnectLink, isSupportedHere, classifyConnectPayload } from "../connectPacket"
import type { HandshakeInlinePacket } from "../handshakeInlineCodec"

const ADDR = "0x3333333333333333333333333333333333333333" as const

function packet(over: Partial<HandshakeInlinePacket> = {}): HandshakeInlinePacket {
  return {
    version: "1.0:testnet",
    kind: "handshake",
    xmtpHandle: "0x1111111111111111111111111111111111111111",
    uuid: "01234567-89ab-4def-8123-456789abcdef",
    ...over,
  }
}

describe("parseConnectLink (single base64url token)", () => {
  it("parses /connect#<token>", () => {
    expect(parseConnectLink("/connect", "#aGVsbG8-_world")).toEqual({
      packet: "aGVsbG8-_world",
      isRequest: false,
    })
  })

  it("parses /request#<token> with isRequest=true", () => {
    expect(parseConnectLink("/request", "#aGVsbG8")).toEqual({
      packet: "aGVsbG8",
      isRequest: true,
    })
  })

  it("tolerates one trailing slash", () => {
    expect(parseConnectLink("/connect/", "#abc")).toEqual({ packet: "abc", isRequest: false })
  })

  it.each([
    ["nested path", "/x/connect", "#abc"],
    ["mixed case path", "/Connect", "#abc"],
    ["unrelated path", "/about", "#abc"],
    ["root path", "/", "#abc"],
    ["no hash", "/connect", ""],
    ["bare hash", "/connect", "#"],
    ["fragment with a dot (old handle.key shape)", "/connect", "#h4ndle.k3y"],
    ["fragment with illegal chars", "/connect", "#ab$cd"],
    ["fragment with a slash", "/connect", "#ab/cd"],
  ])("rejects %s", (_name, pathname, hash) => {
    expect(parseConnectLink(pathname, hash)).toBeNull()
  })
})

describe("isSupportedHere (format AND chain)", () => {
  it.each([
    ["1.0:testnet", "testnet", true],
    ["1.0:mainnet", "testnet", false], // chain mismatch — cross-chain packet
    ["1.0", "testnet", false], // chain-less
    ["1.0:testnet:extra", "testnet", false], // extra segments
    ["2.0:testnet", "testnet", false], // future format
    ["1.1:testnet", "testnet", false],
    ["", "testnet", false],
    ["1.0:sandbox", "sandbox", true],
  ])("(%s, %s) -> %s", (version, network, expected) => {
    expect(isSupportedHere(version, network)).toBe(expected)
  })
})

describe("classifyConnectPayload (name-less only)", () => {
  const NETWORK = "testnet"

  function classify(p: HandshakeInlinePacket, isRequest = false) {
    return classifyConnectPayload(p, { isRequest, network: NETWORK })
  }

  it("supported version + stealthAddress -> embedded", () => {
    expect(classify(packet({ stealthAddress: ADDR }))).toEqual({
      kind: "embedded",
      stealthAddress: ADDR,
    })
  })

  it("embedded for both /connect and /request when an address is present", () => {
    expect(classify(packet({ stealthAddress: ADDR }), true)).toEqual({
      kind: "embedded",
      stealthAddress: ADDR,
    })
  })

  it("no stealthAddress -> download", () => {
    expect(classify(packet())).toEqual({ kind: "download" })
  })

  it("unsupported format + address -> download", () => {
    expect(classify(packet({ version: "2.0:testnet", stealthAddress: ADDR }))).toEqual({
      kind: "download",
    })
  })

  it("chain mismatch + address -> download (never renders a cross-chain address)", () => {
    expect(classify(packet({ version: "1.0:mainnet", stealthAddress: ADDR }))).toEqual({
      kind: "download",
    })
  })
})
