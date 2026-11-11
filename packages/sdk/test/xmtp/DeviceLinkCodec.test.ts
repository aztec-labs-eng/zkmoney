import { describe, it, expect } from "vitest"
import { CodecDecodeError, DeviceLinkCodec, type DeviceLinkContent } from "../../src/xmtp/index.js"

const CODEC = new DeviceLinkCodec()

const offer: DeviceLinkContent = {
  kind: "offer",
  code: "0f".repeat(16),
  pubkey: "ab".repeat(64),
  prf: "cd".repeat(32),
  credentialId: "a2V5Ym9hcmQta2V5LWlk",
}

const keys: DeviceLinkContent = {
  kind: "keys",
  code: "0f".repeat(16),
  owner: `0x${"11".repeat(20)}`,
  root: "ef".repeat(64),
  envelope: "01ab",
  credentialId: "a2V5Ym9hcmQta2V5LWlk",
  address: `0x${"22".repeat(32)}`,
  tag: "alice",
}

const raw = (json: unknown) => ({
  type: CODEC.contentType,
  parameters: {},
  content: new TextEncoder().encode(JSON.stringify(json)),
})

describe("DeviceLinkCodec", () => {
  it("round-trips an offer and the keys", () => {
    expect(CODEC.decode(CODEC.encode(offer))).toEqual(offer)
    expect(CODEC.decode(CODEC.encode(keys))).toEqual(keys)
  })

  it("keeps key material out of the fallback", () => {
    expect(CODEC.encode(offer).fallback).not.toContain("cd".repeat(32))
  })

  it("refuses a malformed payload", () => {
    expect(() => CODEC.decode(raw({ ...offer, prf: "cd" }))).toThrow(CodecDecodeError)
    expect(() => CODEC.decode(raw({ ...offer, kind: "other" }))).toThrow(CodecDecodeError)
    expect(() => CODEC.decode({ ...raw(offer), content: new TextEncoder().encode("{") })).toThrow(
      CodecDecodeError,
    )
  })
})
