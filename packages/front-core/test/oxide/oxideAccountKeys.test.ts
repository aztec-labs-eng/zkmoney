import { describe, expect, it } from "vitest"
import { bytesToHex, concat, keccak256, toBytes, toHex, type Hex } from "viem"
import { privateKeyToAccount, publicKeyToAddress } from "viem/accounts"
import { secp256k1 } from "@noble/curves/secp256k1"
import { deriveXmtpSigner } from "@obsidion/sdk"

import {
  deriveBootstrapKey,
  deriveStealthKey,
  deriveXmtpPublicKey,
  type FieldLike,
} from "../../src/oxide/oxideAccountKeys"

// Fixed wallet secret — mimics Aztec `Fr.toString()` (0x + 64 hex).
const SECRET: FieldLike = { toString: () => `0x${"11".repeat(32)}` }
const SECRET_2: FieldLike = { toString: () => `0x${"22".repeat(32)}` }

describe("oxideAccountKeys — deriveXmtpPublicKey", () => {
  it.each([1n, BigInt(SECRET.toString()), BigInt(SECRET_2.toString())])(
    "matches the wallet's XMTP identity for secret %s",
    (secret) => {
      const masterSecret = { toString: () => toHex(secret, { size: 32 }) }
      const key = deriveXmtpPublicKey(masterSecret)
      const publicKey = concat(["0x04", toHex(key.x, { size: 32 }), toHex(key.y, { size: 32 })])

      expect(publicKeyToAddress(publicKey)).toBe(deriveXmtpSigner(secret).address)
      expect(deriveXmtpPublicKey(masterSecret)).toEqual(key)
    },
  )
})

// Independent reconstruction of oxide's `deriveScalar` (account_keys.ts) — the test
// asserts byte-for-byte parity with oxide's formula, not merely internal determinism.
function oxideScalar(secretHex: string, label: string, order: bigint): bigint {
  const s = BigInt(keccak256(concat([secretHex as Hex, bytesToHex(toBytes(label))]))) % order
  return s === 0n ? 1n : s
}

// Pinned regression vectors for SECRET (captured from the derivation).
const EXPECTED_BOOTSTRAP_ADDRESS = "0x95748F83352CC888ce9a1F61b59A79C0A7ADd8cb"
const EXPECTED_STEALTH_X =
  60108653645162358043287054163428756903413326448798986126465506735450524194451n
const EXPECTED_STEALTH_Y =
  7241406344864825716384357866748866665908494063114572139698909950504214449586n

describe("oxideAccountKeys — deriveBootstrapKey", () => {
  it("matches oxide's domain-separated scalar → secp256k1 EOA", () => {
    const scalar = oxideScalar(SECRET.toString(), "oxide:l1-bootstrap", secp256k1.CURVE.n)
    const expected = privateKeyToAccount(`0x${scalar.toString(16).padStart(64, "0")}`)
    expect(deriveBootstrapKey(SECRET).address).toBe(expected.address)
  })

  it("is deterministic (resume-critical) and secret-separated", () => {
    expect(deriveBootstrapKey(SECRET).address).toBe(deriveBootstrapKey(SECRET).address)
    expect(deriveBootstrapKey(SECRET).address).not.toBe(deriveBootstrapKey(SECRET_2).address)
  })

  it("matches the pinned regression address", () => {
    expect(deriveBootstrapKey(SECRET).address).toBe(EXPECTED_BOOTSTRAP_ADDRESS)
  })
})

describe("oxideAccountKeys — deriveStealthKey", () => {
  it("scalar matches oxide's user-stealth derivation", () => {
    expect(deriveStealthKey(SECRET).scalar).toBe(
      oxideScalar(SECRET.toString(), "oxide:user-stealth", secp256k1.CURVE.n),
    )
  })

  it("publicKey is the uncompressed secp256k1 point of the scalar (on-curve)", () => {
    const { scalar, publicKey } = deriveStealthKey(SECRET)
    // y^2 == x^3 + 7 (mod p) — the stealth point must lie on secp256k1.
    const p = secp256k1.CURVE.p
    expect((publicKey.y * publicKey.y) % p).toBe((publicKey.x ** 3n + 7n) % p)
    expect(scalar).toBeGreaterThan(0n)
  })

  it("matches the pinned regression point + is deterministic", () => {
    expect(deriveStealthKey(SECRET).publicKey.x).toBe(EXPECTED_STEALTH_X)
    expect(deriveStealthKey(SECRET).publicKey.y).toBe(EXPECTED_STEALTH_Y)
    expect(deriveStealthKey(SECRET).scalar).toBe(deriveStealthKey(SECRET).scalar)
  })
})
