import { describe, it, expect } from "vitest"
import {
  parseConnectLink,
  isSupportedConnectVersion,
  parseConnectPayload,
  classifyConnectPayload,
  type ConnectPayload,
} from "../connectPacket"

const ADDR = "0x3333333333333333333333333333333333333333"
const ADDR_CHECKSUMMED = "0x3333333333333333333333333333333333333333"

describe("parseConnectLink", () => {
  it("parses /connect#handle.key", () => {
    expect(parseConnectLink("/connect", "#h4ndle.k3y")).toEqual({
      handle: "h4ndle",
      key: "k3y",
      isRequest: false,
    })
  })

  it("parses /request#handle.key with isRequest=true", () => {
    expect(parseConnectLink("/request", "#h4ndle.k3y")).toEqual({
      handle: "h4ndle",
      key: "k3y",
      isRequest: true,
    })
  })

  it("tolerates one trailing slash", () => {
    expect(parseConnectLink("/connect/", "#h.k")).toEqual({
      handle: "h",
      key: "k",
      isRequest: false,
    })
  })

  it("splits the fragment on the FIRST dot only", () => {
    // The key token itself must be dot-free, so a second dot is invalid.
    expect(parseConnectLink("/connect", "#h.k.x")).toBeNull()
  })

  it.each([
    ["nested path", "/x/connect", "#h.k"],
    ["mixed case path", "/Connect", "#h.k"],
    ["unrelated path", "/about", "#h.k"],
    ["root path", "/", "#h.k"],
    ["no hash", "/connect", ""],
    ["bare hash", "/connect", "#"],
    ["fragment without a dot", "/connect", "#handleonly"],
    ["leading dot (empty handle)", "/connect", "#.key"],
    ["trailing dot (empty key)", "/connect", "#handle."],
    ["handle with illegal chars", "/connect", "#han$dle.key"],
    ["key with illegal chars", "/connect", "#handle.ke!y"],
  ])("rejects %s", (_name, pathname, hash) => {
    expect(parseConnectLink(pathname, hash)).toBeNull()
  })
})

describe("isSupportedConnectVersion", () => {
  it.each([
    ["1.0:testnet", "testnet", true],
    ["1.0:mainnet", "testnet", false], // chain mismatch — cross-chain packet
    ["1.0", "testnet", false], // chain-less
    ["1.0:testnet:extra", "testnet", false], // extra segments — outside the {format}:{chain} contract
    ["2.0:testnet", "testnet", false], // future format
    ["1.1:testnet", "testnet", false],
    ["", "testnet", false],
    ["1.0:sandbox", "sandbox", true],
  ])("(%s, %s) -> %s", (version, network, expected) => {
    expect(isSupportedConnectVersion(version, network)).toBe(expected)
  })
})

describe("parseConnectPayload (fail-closed)", () => {
  it("accepts a minimal {version} payload with no address", () => {
    expect(parseConnectPayload({ version: "1.0:testnet" })).toEqual({
      ok: true,
      payload: { version: "1.0:testnet" },
    })
  })

  it("accepts and checksums a valid stealthAddress; passes amount + memo through", () => {
    const r = parseConnectPayload({
      version: "1.0:testnet",
      stealthAddress: ADDR,
      amount: "1000000",
      memo: "lunch",
    })
    expect(r).toEqual({
      ok: true,
      payload: {
        version: "1.0:testnet",
        stealthAddress: ADDR_CHECKSUMMED,
        amount: "1000000",
        memo: "lunch",
      },
    })
  })

  it("strips non-receive fields (xmtpHandle, l2Address, uuid, time) — R6", () => {
    const r = parseConnectPayload({
      version: "1.0:testnet",
      stealthAddress: ADDR,
      xmtpHandle: "0x1111111111111111111111111111111111111111",
      l2Address: "0x" + "1".repeat(64),
      uuid: "u",
      time: 1,
    })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.payload).not.toHaveProperty("xmtpHandle")
      expect(r.payload).not.toHaveProperty("l2Address")
      expect(r.payload).not.toHaveProperty("uuid")
      expect(r.payload).not.toHaveProperty("time")
    }
  })

  it("accepts amount '0' and a 78-digit max-uint256 amount", () => {
    const max = (2n ** 256n - 1n).toString() // 78 digits
    expect(parseConnectPayload({ version: "1.0:testnet", amount: "0" }).ok).toBe(true)
    expect(parseConnectPayload({ version: "1.0:testnet", amount: max }).ok).toBe(true)
  })

  it.each([
    ["missing version", {}],
    ["empty version", { version: "" }],
    ["non-string version", { version: 1 }],
    ["null payload", null],
    ["array payload", []],
    ["string payload", "hi"],
    ["invalid stealthAddress", { version: "1.0:testnet", stealthAddress: "0x123" }],
    ["null stealthAddress", { version: "1.0:testnet", stealthAddress: null }],
    ["decimal amount", { version: "1.0:testnet", amount: "1.5" }],
    ["negative amount", { version: "1.0:testnet", amount: "-1" }],
    ["hex amount", { version: "1.0:testnet", amount: "0x1" }],
    ["leading-zeros amount", { version: "1.0:testnet", amount: "007" }],
    ["numeric amount", { version: "1.0:testnet", amount: 5 }],
    ["79-digit amount", { version: "1.0:testnet", amount: "9".repeat(79) }],
    ["uint256 overflow amount", { version: "1.0:testnet", amount: (2n ** 256n).toString() }],
    ["memo over 500 chars", { version: "1.0:testnet", memo: "x".repeat(501) }],
    ["non-string memo", { version: "1.0:testnet", memo: 7 }],
  ])("rejects %s", (_name, json) => {
    expect(parseConnectPayload(json)).toEqual({ ok: false })
  })
})

describe("classifyConnectPayload", () => {
  const NETWORK = "testnet"
  const base: ConnectPayload = { version: "1.0:testnet" }
  const withAddr: ConnectPayload = { ...base, stealthAddress: ADDR_CHECKSUMMED }
  const withAddrAmount: ConnectPayload = { ...withAddr, amount: "42" }

  function classify(payload: ConnectPayload, hasName: boolean, isRequest: boolean) {
    return classifyConnectPayload(payload, { hasName, isRequest, network: NETWORK })
  }

  it("/request + addr + amount -> embedded(+amount), named or name-less", () => {
    for (const hasName of [true, false]) {
      expect(classify(withAddrAmount, hasName, true)).toEqual({
        kind: "embedded",
        stealthAddress: ADDR_CHECKSUMMED,
        amount: "42",
      })
    }
  })

  it("/connect + addr + named -> gateway (fresh per-visit address wins)", () => {
    expect(classify(withAddr, true, false)).toEqual({ kind: "gateway" })
  })

  it("/connect + addr + name-less -> embedded with NO amount even if the blob carries one", () => {
    expect(classify(withAddrAmount, false, false)).toEqual({
      kind: "embedded",
      stealthAddress: ADDR_CHECKSUMMED,
    })
  })

  it("no addr -> gateway (named) / download (name-less), both link kinds", () => {
    for (const isRequest of [true, false]) {
      expect(classify(base, true, isRequest)).toEqual({ kind: "gateway" })
      expect(classify(base, false, isRequest)).toEqual({ kind: "download" })
    }
  })

  it("unsupported format + addr -> degrades to gateway/download, amount dropped", () => {
    const future: ConnectPayload = { ...withAddrAmount, version: "2.0:testnet" }
    expect(classify(future, true, true)).toEqual({ kind: "gateway" })
    expect(classify(future, false, true)).toEqual({ kind: "download" })
  })

  it("chain mismatch + addr -> degrades (never renders a cross-chain address)", () => {
    const crossChain: ConnectPayload = { ...withAddrAmount, version: "1.0:mainnet" }
    expect(classify(crossChain, true, true)).toEqual({ kind: "gateway" })
    expect(classify(crossChain, false, true)).toEqual({ kind: "download" })
  })
})
