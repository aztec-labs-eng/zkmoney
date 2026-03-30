import { describe, it, expect, beforeEach, beforeAll } from "vitest"
import { createHash } from "crypto"
import { p256 } from "@noble/curves/p256"
import { AppAttestFPCService } from "../../src/appAttest/appAttestService.js"
import { ApprovalSigner } from "../../src/appAttest/approvalSigner.js"
import { clearUserRateLimitStore } from "../../src/appAttest/rateLimiter.js"
import type {
  EnrollmentPortalClient,
  Enrollment,
} from "../../src/appAttest/enrollmentPortalClient.js"
import { Fr } from "@aztec/foundation/curves/bn254"

// Test signing key (same as fixtures)
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

/**
 * Create a mock EnrollmentPortalClient for testing.
 */
function createMockEnrollmentClient(enrollments: Map<string, Enrollment>): EnrollmentPortalClient {
  return {
    async isEnrolled(userIdHash: `0x${string}`): Promise<boolean> {
      const enrollment = enrollments.get(userIdHash.toLowerCase())
      return enrollment?.active ?? false
    },
    async getEnrollment(userIdHash: `0x${string}`): Promise<Enrollment | null> {
      return enrollments.get(userIdHash.toLowerCase()) ?? null
    },
  } as EnrollmentPortalClient
}

function hexToBuffer(hex: string): Buffer {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex
  return Buffer.from(normalized, "hex")
}

describe("appAttestService", () => {
  describe("approveTransaction (L1 enrollment + P256 verification)", () => {
    let p256PrivKey: Uint8Array
    let p256PubKey: Uint8Array
    let userIdHashHex: string
    let tpkMHashHex: string
    let service: AppAttestFPCService

    beforeAll(() => {
      // Generate test P256 keypair
      p256PrivKey = p256.utils.randomPrivateKey()
      p256PubKey = p256.getPublicKey(p256PrivKey, false) // uncompressed

      // Compute userIdHash = SHA256(uncompressed pubkey)
      userIdHashHex = createHash("sha256").update(p256PubKey).digest("hex")

      // Random tpkMHash
      tpkMHashHex = createHash("sha256").update("test-tpkm").digest("hex")

      // Create enrollment map
      const pubkeyX = `0x${Buffer.from(p256PubKey.slice(1, 33)).toString("hex")}` as `0x${string}`
      const pubkeyY = `0x${Buffer.from(p256PubKey.slice(33, 65)).toString("hex")}` as `0x${string}`

      const enrollments = new Map<string, Enrollment>()
      enrollments.set(`0x${userIdHashHex}`, {
        active: true,
        enrolledAt: BigInt(Date.now()),
        expiresAt: 0n,
        p256PubkeyX: pubkeyX,
        p256PubkeyY: pubkeyY,
        tpkMHash: `0x${tpkMHashHex}`,
      })

      const mockClient = createMockEnrollmentClient(enrollments)
      const signer = new ApprovalSigner(BACKEND_PRIVATE_KEY_BYTES)

      service = new AppAttestFPCService(signer, mockClient)
    })

    beforeEach(() => {
      clearUserRateLimitStore()
    })

    /**
     * Build P256 preimage matching what appAttestService.ts constructs.
     * 74 bytes: userIdHash(32) || tpkMHash(32) || validUntil(8 BE) || txIndex(2 BE)
     */
    function buildP256Preimage(validUntil: number, txIndex: number): Buffer {
      const preimage = Buffer.alloc(74)
      hexToBuffer(userIdHashHex).copy(preimage, 0)
      hexToBuffer(tpkMHashHex).copy(preimage, 32)
      preimage.writeBigUInt64BE(BigInt(validUntil), 64)
      preimage.writeUInt16BE(txIndex, 72)
      return preimage
    }

    it("should approve with valid P256 signature", async () => {
      const validUntil = Math.floor(Date.now() / 1000) + 300
      const txIndex = 0

      const preimage = buildP256Preimage(validUntil, txIndex)
      const hash = createHash("sha256").update(preimage).digest()
      const sig = p256.sign(hash, p256PrivKey)
      const sigHex = Buffer.from(sig.toCompactRawBytes()).toString("hex")

      const result = await service.approveTransaction(
        userIdHashHex,
        tpkMHashHex,
        sigHex,
        validUntil,
      )

      const expectedUserIdHash = Fr.fromBufferReduce(Buffer.from(userIdHashHex, "hex"))
      expect(result.userIdHash.toString()).toBe(expectedUserIdHash.toString())
      expect(result.txIndex).toBe(0)
      expect(result.validUntil).toBe(validUntil)
      expect(Buffer.from(result.signature, "base64").length).toBe(64)
    })

    it("should reject unenrolled user via L1", async () => {
      await expect(
        service.approveTransaction(
          "0000000000000000000000000000000000000000000000000000000000000000",
          tpkMHashHex,
          "00".repeat(64),
        ),
      ).rejects.toThrow("User not enrolled")
    })

    it("should reject invalid P256 signature", async () => {
      const wrongSig = "00".repeat(64)

      await expect(
        service.approveTransaction(userIdHashHex, tpkMHashHex, wrongSig),
      ).rejects.toThrow("Invalid P256 signature")
    })

    it("should enforce rate limit with L1 enrollment", async () => {
      const validUntil = Math.floor(Date.now() / 1000) + 300

      // Exhaust rate limit
      for (let i = 0; i < 20; i++) {
        const preimage = buildP256Preimage(validUntil, i)
        const hash = createHash("sha256").update(preimage).digest()
        const sig = p256.sign(hash, p256PrivKey)
        const sigHex = Buffer.from(sig.toCompactRawBytes()).toString("hex")

        const result = await service.approveTransaction(
          userIdHashHex,
          tpkMHashHex,
          sigHex,
          validUntil,
        )
        expect(result.txIndex).toBe(i)
      }

      // 21st should fail
      await expect(
        service.approveTransaction(userIdHashHex, tpkMHashHex, "00".repeat(64)),
      ).rejects.toThrow("Daily transaction limit exceeded")
    })
  })
})
