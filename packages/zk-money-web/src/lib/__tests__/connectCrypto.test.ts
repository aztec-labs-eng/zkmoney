import { describe, it, expect } from "vitest"
import { decryptConnectBlob, fromBase64Url } from "../connectCrypto"
import goldenVector from "./fixtures/connect-golden-vector.json"

// Cross-implementation parity GATE (modeled on
// packages/l1-bridge/test/stealth-derivation-parity.mobile.test.ts): the
// fixture was produced by the SDK's HandshakeConnectService.encrypt, so this
// proves the SPA's decrypt port matches the SDK scheme byte-for-byte. The
// fixture bytes are branch-provisional; the parity relationship is not.

const { fragmentKeyB64url, blobBase64, expectedPayload } = goldenVector

function tamper(b64: string, byteIndex: number): string {
  const bin = atob(b64)
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  const i = byteIndex < 0 ? bytes.length + byteIndex : byteIndex
  bytes[i] ^= 0x01
  return btoa(String.fromCharCode(...bytes))
}

describe("decryptConnectBlob", () => {
  it("decrypts the SDK-produced golden vector (parity with HandshakeConnectService.encrypt)", () => {
    const plaintext = decryptConnectBlob(blobBase64, fragmentKeyB64url)
    const parsed = JSON.parse(new TextDecoder().decode(plaintext))
    expect(parsed).toEqual(expectedPayload)
  })

  it("decodes the base64url key identically with and without padding", () => {
    const stripped = fromBase64Url(fragmentKeyB64url)
    const padded = fromBase64Url(fragmentKeyB64url + "==")
    expect(padded).toEqual(stripped)
    expect(stripped.length).toBe(16)
  })

  describe("fails closed with one opaque error", () => {
    const cases: Array<[string, () => void]> = [
      [
        "tampered ciphertext byte",
        () => decryptConnectBlob(tamper(blobBase64, 12), fragmentKeyB64url),
      ],
      ["flipped nonce first byte", () => decryptConnectBlob(tamper(blobBase64, 0), fragmentKeyB64url)],
      ["flipped tag last byte", () => decryptConnectBlob(tamper(blobBase64, -1), fragmentKeyB64url)],
      [
        "wrong fragment key",
        () => decryptConnectBlob(blobBase64, "AAAAAAAAAAAAAAAAAAAAAA"),
      ],
      ["wrong-length fragment key (1 byte)", () => decryptConnectBlob(blobBase64, "AA")],
      ["blob shorter than nonce+tag", () => decryptConnectBlob(btoa("short"), fragmentKeyB64url)],
      ["empty blob", () => decryptConnectBlob("", fragmentKeyB64url)],
      ["non-base64 blob", () => decryptConnectBlob("!!!not-base64!!!", fragmentKeyB64url)],
      ["non-base64url key", () => decryptConnectBlob(blobBase64, "!!!")],
    ]

    it.each(cases)("%s", (_name, run) => {
      expect(run).toThrowError("Connect packet authentication failed")
    })
  })
})
