import { describe, expect, test } from "vitest"
import {
  CONNECT_FORMAT_VERSION,
  buildConnectLink,
  parseConnectLink,
  isSupportedConnectVersion,
} from "../src/handshake.ts"

// These mirror the canonical mobile leaf
// (wallet-mobile/src/utils/qrPayload.ts). Keep the two in sync — a drift here
// would mint links the app's scanner can't parse (or vice-versa).
describe("handshake link helpers", () => {
  // A realistic mint: 32-hex handle, base64url key (exercises `-` and `_`).
  const handle = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
  const key = "Zm9vYmFy-_Qk"

  test("buildConnectLink → parseConnectLink round-trips a named link", () => {
    const link = buildConnectLink("sandbox-bot", handle, key)
    expect(link).toBe(`sandbox-bot.zk.money/connect#${handle}.${key}`)
    expect(parseConnectLink(link)).toEqual({ name: "sandbox-bot", handle, key })
  })

  test("buildConnectLink → parseConnectLink round-trips the name-less form", () => {
    const link = buildConnectLink(undefined, handle, key)
    expect(link).toBe(`zk.money/connect#${handle}.${key}`)
    expect(parseConnectLink(link)).toEqual({ handle, key })
  })

  test("parseConnectLink tolerates an https:// prefix and a leading @", () => {
    const link = buildConnectLink("sandbox-bot", handle, key)
    const expected = { name: "sandbox-bot", handle, key }
    expect(parseConnectLink(`https://${link}`)).toEqual(expected)
    expect(parseConnectLink(`@${link}`)).toEqual(expected)
  })

  test("parseConnectLink rejects unknown handshake-style paths", () => {
    expect(parseConnectLink(`sandbox-bot.zk.money/legacy#${handle}.${key}`)).toBeNull()
  })

  test("parseConnectLink rejects non-connect links (so the bare-tag path can take over)", () => {
    expect(parseConnectLink("sandbox-bot.zk.money")).toBeNull()
    expect(parseConnectLink("https://foo.zk.money/")).toBeNull()
    expect(parseConnectLink("garbage")).toBeNull()
    expect(parseConnectLink("")).toBeNull()
  })

  test("parseConnectLink rejects a malformed fragment", () => {
    // empty key after the delimiter, and a fragment with no delimiter at all
    expect(parseConnectLink(`x.zk.money/connect#${handle}.`)).toBeNull()
    expect(parseConnectLink("x.zk.money/connect#nodothere")).toBeNull()
  })

  test("isSupportedConnectVersion gates on the FORMAT part only", () => {
    expect(isSupportedConnectVersion(`${CONNECT_FORMAT_VERSION}:sandbox`)).toBe(true)
    expect(isSupportedConnectVersion(`${CONNECT_FORMAT_VERSION}:testnet`)).toBe(true)
    expect(isSupportedConnectVersion("2.0:sandbox")).toBe(false)
    expect(isSupportedConnectVersion("")).toBe(false)
  })
})
