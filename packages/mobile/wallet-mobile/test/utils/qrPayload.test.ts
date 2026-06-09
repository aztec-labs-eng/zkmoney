import { describe, expect, it } from "vitest"
import {
  buildConnectLink,
  parseConnectLink,
  parseUserTagFromQRPayload,
} from "../../src/utils/qrPayload"

// A handle / key drawn from the base64url + hex alphabet (no `.`), as the
// connect locator and AEAD key actually are at runtime.
const HANDLE = "a1B2c3D4-_eFgH5"
const KEY = "Zm9vYmFy_-Quux42"

describe("buildConnectLink", () => {
  it("builds `{name}.zk.money/connect#<handle>.<key>` with the key in the fragment", () => {
    expect(buildConnectLink("alice", HANDLE, KEY)).toBe(`alice.zk.money/connect#${HANDLE}.${KEY}`)
  })

  it("collapses to a name-less host when no name is given (v5 forward-compat)", () => {
    expect(buildConnectLink(undefined, HANDLE, KEY)).toBe(`zk.money/connect#${HANDLE}.${KEY}`)
  })
})

describe("parseConnectLink", () => {
  it("round-trips handle + key + name through build → parse", () => {
    const link = buildConnectLink("alice", HANDLE, KEY)
    expect(parseConnectLink(link)).toEqual({ name: "alice", handle: HANDLE, key: KEY })
  })

  it("round-trips the name-less form (no `name` key in the result)", () => {
    const link = buildConnectLink(undefined, HANDLE, KEY)
    expect(parseConnectLink(link)).toEqual({ handle: HANDLE, key: KEY })
  })

  it("accepts an explicit https:// scheme", () => {
    expect(parseConnectLink(`https://alice.zk.money/connect#${HANDLE}.${KEY}`)).toEqual({
      name: "alice",
      handle: HANDLE,
      key: KEY,
    })
  })

  it("rejects unknown handshake-style paths", () => {
    expect(parseConnectLink(`alice.zk.money/legacy#${HANDLE}.${KEY}`)).toBeNull()
  })

  it("never drops the key when the key itself contains base64url chars", () => {
    const trickyKey = "AAA-_BBB"
    expect(parseConnectLink(buildConnectLink("bob", HANDLE, trickyKey))?.key).toBe(trickyKey)
  })

  it("returns null for an empty payload", () => {
    expect(parseConnectLink("")).toBeNull()
  })

  it("returns null for a foreign host", () => {
    expect(parseConnectLink(`https://evil.com/connect#${HANDLE}.${KEY}`)).toBeNull()
  })

  it("returns null when the fragment (key) is missing", () => {
    expect(parseConnectLink(`alice.zk.money/connect#${HANDLE}`)).toBeNull()
    expect(parseConnectLink(`alice.zk.money/connect`)).toBeNull()
    expect(parseConnectLink(`alice.zk.money/connect#`)).toBeNull()
  })

  it("returns null when the handle is missing (leading dot)", () => {
    expect(parseConnectLink(`alice.zk.money/connect#.${KEY}`)).toBeNull()
  })

  it("returns null for out-of-charset tokens", () => {
    expect(parseConnectLink(`alice.zk.money/connect#${HANDLE}.bad key!`)).toBeNull()
  })

  it("returns null for a plain user tag link (no /connect path)", () => {
    expect(parseConnectLink("alice.zk.money")).toBeNull()
    expect(parseConnectLink("https://alice.zk.money")).toBeNull()
  })
})

describe("dispatch ordering safety (connect vs. legacy bare-tag parser)", () => {
  it("a /connect#… link IS parsed by parseConnectLink and is NOT a bare tag for the caller", () => {
    const link = buildConnectLink("alice", HANDLE, KEY)

    // parseConnectLink wins, recovering both halves.
    expect(parseConnectLink(link)).toEqual({ name: "alice", handle: HANDLE, key: KEY })

    // Unknown path payloads are not bare user tags, so the fallback parser
    // will not reinterpret a handshake URL after the connect parser handles it.
    expect(parseUserTagFromQRPayload(link)).toBeNull()
  })

  it("a plain user tag link falls through parseConnectLink to the legacy parser", () => {
    expect(parseConnectLink("alice.zk.money")).toBeNull()
    expect(parseUserTagFromQRPayload("alice.zk.money")).toBe("alice")
  })
})
