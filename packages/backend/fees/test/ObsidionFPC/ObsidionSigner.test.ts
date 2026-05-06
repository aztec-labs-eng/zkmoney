import { describe, it, expect, beforeAll } from "vitest"
import { ObsidionSigner, QUOTE_SELECTOR } from "../../src/ObsidionFPC/ObsidionSigner.js"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

// Test private key (32 bytes) — same as other test suites
const TEST_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

describe("ObsidionSigner", () => {
  let signer: ObsidionSigner
  let schnorr: Schnorr

  beforeAll(() => {
    signer = new ObsidionSigner(TEST_PRIVATE_KEY_BYTES)
    schnorr = new Schnorr()
  })

  describe("quote flow", () => {
    it("should produce a 64-byte signature", async () => {
      const sig = await signer.signQuote({
        fpcAddress: AztecAddress.fromBigInt(1n),
        acceptedAsset: AztecAddress.fromBigInt(2n),
        fjFeeAmount: 1000n,
        aaPaymentAmount: 1200n,
        validUntil: 20260308n,
        userAddress: AztecAddress.fromBigInt(3n),
      })
      expect(sig.length).toBe(64)
    })

    it("should produce verifiable signatures", async () => {
      const params = {
        fpcAddress: AztecAddress.fromBigInt(100n),
        acceptedAsset: AztecAddress.fromBigInt(200n),
        fjFeeAmount: 5000n,
        aaPaymentAmount: 6000n,
        validUntil: 20260308n,
        userAddress: AztecAddress.fromBigInt(300n),
      }

      const sig = await signer.signQuote(params)
      const quoteHash = await ObsidionSigner.computeQuoteHash(params)

      const privKey = GrumpkinScalar.fromBuffer(TEST_PRIVATE_KEY_BYTES)
      const computedPubKey = await schnorr.computePublicKey(privKey)
      const schnorrSig = SchnorrSignature.fromBuffer(sig)

      const verified = await schnorr.verifySignature(
        quoteHash.toBuffer(),
        computedPubKey,
        schnorrSig,
      )
      expect(verified).toBe(true)
    })

    it("should produce different signatures for different amounts", async () => {
      const baseParams = {
        fpcAddress: AztecAddress.fromBigInt(1n),
        acceptedAsset: AztecAddress.fromBigInt(2n),
        fjFeeAmount: 1000n,
        aaPaymentAmount: 1200n,
        validUntil: 20260308n,
        userAddress: AztecAddress.fromBigInt(3n),
      }

      const sig1 = await signer.signQuote(baseParams)
      const sig2 = await signer.signQuote({ ...baseParams, aaPaymentAmount: 1300n })
      expect(sig1.equals(sig2)).toBe(false)
    })

    it("should produce different signatures for different users", async () => {
      const baseParams = {
        fpcAddress: AztecAddress.fromBigInt(1n),
        acceptedAsset: AztecAddress.fromBigInt(2n),
        fjFeeAmount: 1000n,
        aaPaymentAmount: 1200n,
        validUntil: 20260308n,
        userAddress: AztecAddress.fromBigInt(3n),
      }

      const sig1 = await signer.signQuote(baseParams)
      const sig2 = await signer.signQuote({
        ...baseParams,
        userAddress: AztecAddress.fromBigInt(4n),
      })
      expect(sig1.equals(sig2)).toBe(false)
    })

    it("should compute deterministic quote hashes", async () => {
      const params = {
        fpcAddress: AztecAddress.fromBigInt(1n),
        acceptedAsset: AztecAddress.fromBigInt(2n),
        fjFeeAmount: 1000n,
        aaPaymentAmount: 1200n,
        validUntil: 20260308n,
        userAddress: AztecAddress.fromBigInt(3n),
      }

      const hash1 = await ObsidionSigner.computeQuoteHash(params)
      const hash2 = await ObsidionSigner.computeQuoteHash(params)
      expect(hash1.toString()).toBe(hash2.toString())
    })
  })

  describe("domain separation", () => {
    it("should use correct selector constants", () => {
      expect(QUOTE_SELECTOR).toBe(0xa2a04078)
    })
  })

  describe("public key", () => {
    it("should return public key as Fr values", async () => {
      const pk = await signer.getPublicKeyFr()
      expect(pk.x).toBeInstanceOf(Fr)
      expect(pk.y).toBeInstanceOf(Fr)
    })

    it("should return public key as Buffers", async () => {
      const pk = await signer.getPublicKey()
      expect(pk.x.length).toBe(32)
      expect(pk.y.length).toBe(32)
    })
  })
})
