import { p256 } from "@noble/curves/p256"
import { bytesToHex } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import { cosignDigest } from "../../../src/engine/card/record"
import { deriveRecoveryKey, recoveryKeyArg, signRecovery } from "../../../src/engine/card/recovery"

// Vectors computed with Python (hmac, hashlib and pure-Python P-256), and the digest checked against
// `card-contracts`' `cosignMessage`, not against this code.
const MSK = Uint8Array.from({ length: 32 }, (_, i) => i)

describe("recovery key", () => {
  it("derives the P-256 key from the account secret alone", () => {
    expect(bytesToHex(deriveRecoveryKey(MSK))).toBe(
      "c9eb4d8d322e4851aaf4b2dc51a62661dae8599a6ce95abf2c6ab25e1783649f",
    )
  })

  it("gives the public key as the Vault's four 128-bit halves", () => {
    expect(recoveryKeyArg(deriveRecoveryKey(MSK))).toEqual({
      x_hi: 0x14631b36638d298963ca183e4e0c50d7n,
      x_lo: 0x04d30c231ba49a9c1335ea58b3b566aen,
      y_hi: 0x73071021f8f501ebb0d96a5c639cf52bn,
      y_lo: 0x98c7f6c8d6471dc29b02c254c95eb328n,
    })
  })

  it("signs the new cardholder with the recovery action, which the public key verifies", () => {
    const sk = deriveRecoveryKey(MSK)
    const input = {
      vault: 0x1234567890abcdefn,
      newCardholder: 0xabcdefn,
      nonce: 41n,
      expiry: 1700000600n,
    }
    const digest = cosignDigest({
      vault: input.vault,
      action: "recover",
      arg: input.newCardholder,
      arg2: 0n,
      amount: 0n,
      nonce: input.nonce,
      expiry: input.expiry,
    })
    expect(bytesToHex(digest)).toBe(
      "d3b6a3957fe605ad1bbd91c6d2fa1eb72da7de74134bfbc3bc70c986bcef9cac",
    )
    const sig = signRecovery(sk, input)
    expect(sig.length).toBe(64)
    expect(p256.verify(sig, digest, p256.getPublicKey(sk))).toBe(true)
  })
})
