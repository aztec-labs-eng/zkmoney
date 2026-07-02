import { describe, it, expect } from "vitest"
import { randomBytes } from "node:crypto"
import {
  decryptPlayIntegrityToken,
  expectedNonce,
  nonceMatches,
  evaluateVerdicts,
} from "../../src/attestation/playIntegrityToken.js"
import { buildToken, makeKeys, computeNonce } from "./fixtures/buildToken.js"

const PAYLOAD = {
  requestDetails: {
    requestPackageName: "xyz.obsidion.mobile",
    nonce: "abc",
    timestampMillis: "1750000000000",
  },
  appIntegrity: { appRecognitionVerdict: "PLAY_RECOGNIZED", packageName: "xyz.obsidion.mobile" },
  deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_DEVICE_INTEGRITY"] },
}

describe("decryptPlayIntegrityToken", () => {
  it("round-trips an encrypted token", () => {
    const { kek, secretKey, uncompressedPublicKey } = makeKeys()
    const token = buildToken(PAYLOAD, kek, secretKey)
    const payload = decryptPlayIntegrityToken(
      token,
      kek.toString("base64"),
      Buffer.from(uncompressedPublicKey).toString("base64"),
    )
    expect(payload).toEqual(PAYLOAD)
  })

  it("accepts a raw 64-byte x||y signing key", () => {
    const { kek, secretKey, uncompressedPublicKey } = makeKeys()
    const token = buildToken(PAYLOAD, kek, secretKey)
    const rawKey = Buffer.from(uncompressedPublicKey.slice(1)).toString("base64")
    expect(decryptPlayIntegrityToken(token, kek.toString("base64"), rawKey)).toEqual(PAYLOAD)
  })

  it("rejects a tampered ciphertext", () => {
    const { kek, secretKey, uncompressedPublicKey } = makeKeys()
    const token = buildToken(PAYLOAD, kek, secretKey)
    const parts = token.split(".")
    const ct = Buffer.from(parts[3], "base64url")
    ct[0] ^= 0xff
    parts[3] = ct.toString("base64url")
    expect(() =>
      decryptPlayIntegrityToken(
        parts.join("."),
        kek.toString("base64"),
        Buffer.from(uncompressedPublicKey).toString("base64"),
      ),
    ).toThrow()
  })

  it("rejects a token signed by the wrong key", () => {
    const { kek, secretKey } = makeKeys()
    const otherKeys = makeKeys()
    const token = buildToken(PAYLOAD, kek, secretKey)
    expect(() =>
      decryptPlayIntegrityToken(
        token,
        kek.toString("base64"),
        Buffer.from(otherKeys.uncompressedPublicKey).toString("base64"),
      ),
    ).toThrow("Play Integrity token signature verification failed")
  })

  it("rejects a token decrypted with the wrong KEK", () => {
    const { kek, secretKey, uncompressedPublicKey } = makeKeys()
    const token = buildToken(PAYLOAD, kek, secretKey)
    expect(() =>
      decryptPlayIntegrityToken(
        token,
        randomBytes(32).toString("base64"),
        Buffer.from(uncompressedPublicKey).toString("base64"),
      ),
    ).toThrow()
  })

  it("rejects malformed tokens", () => {
    expect(() => decryptPlayIntegrityToken("a.b.c", "", "")).toThrow(
      "malformed token: expected 5 JWE segments",
    )
  })
})

describe("nonce binding", () => {
  it("expectedNonce is unpadded base64url of SHA-256(clientDataHash || signature)", () => {
    const clientDataHash = randomBytes(32)
    const signature = randomBytes(64)
    const nonce = expectedNonce(clientDataHash, signature)
    expect(nonce).toBe(computeNonce(clientDataHash, signature))
    expect(nonce).not.toMatch(/[=+/]/)
  })

  it("nonceMatches accepts the bound nonce, with or without padding", () => {
    const clientDataHash = randomBytes(32)
    const signature = randomBytes(64)
    const nonce = expectedNonce(clientDataHash, signature)
    expect(nonceMatches({ requestDetails: { nonce } }, clientDataHash, signature)).toBe(true)
    expect(
      nonceMatches({ requestDetails: { nonce: nonce + "==" } }, clientDataHash, signature),
    ).toBe(true)
  })

  it("nonceMatches rejects other nonces and missing nonces", () => {
    const clientDataHash = randomBytes(32)
    const signature = randomBytes(64)
    expect(nonceMatches({ requestDetails: { nonce: "AAAA" } }, clientDataHash, signature)).toBe(
      false,
    )
    expect(nonceMatches({}, clientDataHash, signature)).toBe(false)
    const otherSignature = randomBytes(64)
    const nonce = expectedNonce(clientDataHash, otherSignature)
    expect(nonceMatches({ requestDetails: { nonce } }, clientDataHash, signature)).toBe(false)
  })
})

describe("evaluateVerdicts", () => {
  const pkg = "xyz.obsidion.mobile"

  it("passes strict verdicts as production", () => {
    const result = evaluateVerdicts(PAYLOAD, pkg, false)
    expect(result.ok).toBe(true)
    expect(result.environment).toBe("production")
  })

  it("accepts MEETS_STRONG_INTEGRITY", () => {
    const payload = {
      ...PAYLOAD,
      deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_STRONG_INTEGRITY"] },
    }
    expect(evaluateVerdicts(payload, pkg, false).ok).toBe(true)
  })

  it("rejects unrecognized apps", () => {
    const payload = { ...PAYLOAD, appIntegrity: { appRecognitionVerdict: "UNRECOGNIZED_VERSION" } }
    const result = evaluateVerdicts(payload, pkg, false)
    expect(result.ok).toBe(false)
    expect(result.detail).toContain("appRecognitionVerdict=UNRECOGNIZED_VERSION")
  })

  it("rejects devices without integrity", () => {
    const payload = { ...PAYLOAD, deviceIntegrity: { deviceRecognitionVerdict: [] } }
    expect(evaluateVerdicts(payload, pkg, false).ok).toBe(false)
  })

  it("rejects package name mismatches", () => {
    expect(evaluateVerdicts(PAYLOAD, "com.other.app", false).ok).toBe(false)
  })

  it("allowDev downgrades failures to development instead of rejecting", () => {
    const payload = { ...PAYLOAD, deviceIntegrity: { deviceRecognitionVerdict: [] } }
    const result = evaluateVerdicts(payload, pkg, true)
    expect(result.ok).toBe(true)
    expect(result.environment).toBe("development")
  })

  it("allowDev still reports production when strict verdicts pass", () => {
    expect(evaluateVerdicts(PAYLOAD, pkg, true).environment).toBe("production")
  })
})
