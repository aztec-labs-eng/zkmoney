import { describe, expect, it } from "vitest"
import {
  buildBlobLink,
  parseBlobLink,
  parseUserTagFromQRPayload,
} from "../../src/utils/qrPayload"

// A handle / key drawn from the base64url + hex alphabet (no `.`), as the
// blob locator and AEAD key actually are at runtime.
const HANDLE = "a1B2c3D4-_eFgH5"
const KEY = "Zm9vYmFy_-Quux42"

describe("buildBlobLink", () => {
  it("builds `{name}.zk.money/blob#<handle>.<key>` with the key in the fragment", () => {
    expect(buildBlobLink("alice", HANDLE, KEY)).toBe(`alice.zk.money/blob#${HANDLE}.${KEY}`)
  })

  it("collapses to a name-less host when no name is given (v5 forward-compat)", () => {
    expect(buildBlobLink(undefined, HANDLE, KEY)).toBe(`zk.money/blob#${HANDLE}.${KEY}`)
  })
})

describe("parseBlobLink", () => {
  it("round-trips handle + key + name through build → parse", () => {
    const link = buildBlobLink("alice", HANDLE, KEY)
    expect(parseBlobLink(link)).toEqual({ name: "alice", handle: HANDLE, key: KEY })
  })

  it("round-trips the name-less form (no `name` key in the result)", () => {
    const link = buildBlobLink(undefined, HANDLE, KEY)
    expect(parseBlobLink(link)).toEqual({ handle: HANDLE, key: KEY })
  })

  it("accepts an explicit https:// scheme", () => {
    expect(parseBlobLink(`https://alice.zk.money/blob#${HANDLE}.${KEY}`)).toEqual({
      name: "alice",
      handle: HANDLE,
      key: KEY,
    })
  })

  it("never drops the key when the key itself contains base64url chars", () => {
    const trickyKey = "AAA-_BBB"
    expect(parseBlobLink(buildBlobLink("bob", HANDLE, trickyKey))?.key).toBe(trickyKey)
  })

  it("returns null for an empty payload", () => {
    expect(parseBlobLink("")).toBeNull()
  })

  it("returns null for a foreign host", () => {
    expect(parseBlobLink(`https://evil.com/blob#${HANDLE}.${KEY}`)).toBeNull()
  })

  it("returns null when the fragment (key) is missing", () => {
    expect(parseBlobLink(`alice.zk.money/blob#${HANDLE}`)).toBeNull()
    expect(parseBlobLink(`alice.zk.money/blob`)).toBeNull()
    expect(parseBlobLink(`alice.zk.money/blob#`)).toBeNull()
  })

  it("returns null when the handle is missing (leading dot)", () => {
    expect(parseBlobLink(`alice.zk.money/blob#.${KEY}`)).toBeNull()
  })

  it("returns null for out-of-charset tokens", () => {
    expect(parseBlobLink(`alice.zk.money/blob#${HANDLE}.bad key!`)).toBeNull()
  })

  it("returns null for a plain user tag link (no /blob path)", () => {
    expect(parseBlobLink("alice.zk.money")).toBeNull()
    expect(parseBlobLink("https://alice.zk.money")).toBeNull()
  })
})

describe("dispatch ordering safety (blob vs. legacy bare-tag parser)", () => {
  it("a /blob#… link IS parsed by parseBlobLink and is NOT a bare tag for the caller", () => {
    const link = buildBlobLink("alice", HANDLE, KEY)

    // parseBlobLink wins, recovering both halves.
    expect(parseBlobLink(link)).toEqual({ name: "alice", handle: HANDLE, key: KEY })

    // The legacy parser greedily matches *.zk.money, so it would mis-add
    // "alice" as a bare contact if it ran first — which is exactly why the
    // scan handler (Unit 8) must try parseBlobLink first and only fall back
    // on null. This asserts the legacy parser still matches the host (so the
    // ordering, not a regex tweak, is what protects us).
    expect(parseUserTagFromQRPayload(link)).toBe("alice")
  })

  it("a plain user tag link falls through parseBlobLink to the legacy parser", () => {
    expect(parseBlobLink("alice.zk.money")).toBeNull()
    expect(parseUserTagFromQRPayload("alice.zk.money")).toBe("alice")
  })
})
