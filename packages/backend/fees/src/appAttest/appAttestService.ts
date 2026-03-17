import { AppAttestFeePaymentMethod } from "@obsidion/sdk"
import { checkUserRateLimit } from "./rateLimiter.js"
import { ApprovalSigner } from "./approvalSigner.js"
import { p256 } from "@noble/curves/p256"
import { createHash } from "crypto"
import type { EnrollmentPortalClient } from "./enrollmentPortalClient.js"
import type { ApproveResponse } from "./types.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { hexToBuffer, normalizeHex } from "./hex.js"

/**
 * Orchestrator for App Attest transaction approval.
 */
export class AppAttestFPCService {
  private signer: ApprovalSigner
  private enrollmentClient: EnrollmentPortalClient

  constructor(signer: ApprovalSigner, enrollmentClient: EnrollmentPortalClient) {
    this.signer = signer
    this.enrollmentClient = enrollmentClient
  }

  /**
   * Approve a transaction for an enrolled user.
   *
   * Flow:
   * 1. Look up enrollment from L1
   * 2. Verify P256 signature over (userIdHash || tpkMHash || validUntil || txIndex)
   * 3. Check rate limit
   * 4. Schnorr-sign the approval
   */
  async approveTransaction(
    userIdHashHex: string,
    tpkMHashHex: string,
    p256SignatureHex: string,
    validUntil?: number,
  ): Promise<ApproveResponse> {
    // Check enrollment via L1
    const normalizedUserIdHashHex = normalizeHex(userIdHashHex)
    const normalizedTpkMHashHex = normalizeHex(tpkMHashHex)
    const enrollment = await this.enrollmentClient.getEnrollment(
      `0x${normalizedUserIdHashHex}` as `0x${string}`,
    )
    if (!enrollment || !enrollment.active) {
      throw new Error("User not enrolled")
    }

    // Use provided validUntil or compute: now + 5 minutes
    if (validUntil === undefined) {
      validUntil = Math.floor(Date.now() / 1000) + 300
    }

    // Get txIndex from rate limiter
    const txIndex = checkUserRateLimit(normalizedUserIdHashHex)
    if (txIndex === null) {
      throw new Error("Daily transaction limit exceeded")
    }

    // Build 74-byte preimage: userIdHash(32) || tpkMHash(32) || validUntil(8 BE) || txIndex(2 BE)
    const preimage = Buffer.alloc(74)
    hexToBuffer(normalizedUserIdHashHex).copy(preimage, 0)
    hexToBuffer(normalizedTpkMHashHex).copy(preimage, 32)
    preimage.writeBigUInt64BE(BigInt(validUntil), 64)
    preimage.writeUInt16BE(txIndex, 72)

    // SHA256 hash the preimage
    const hash = createHash("sha256").update(preimage).digest()

    // Reconstruct P256 public key from enrollment
    const pubkeyX = Buffer.from(enrollment.p256PubkeyX.slice(2), "hex")
    const pubkeyY = Buffer.from(enrollment.p256PubkeyY.slice(2), "hex")
    const pubkeyUncompressed = Buffer.concat([Buffer.from([0x04]), pubkeyX, pubkeyY])

    // Verify P256 signature
    const sigBytes = hexToBuffer(p256SignatureHex)
    try {
      const valid = p256.verify(sigBytes, hash, pubkeyUncompressed)
      if (!valid) {
        throw new Error("Invalid P256 signature")
      }
    } catch (e: any) {
      throw new Error("Invalid P256 signature")
    }

    // Sign the approval
    const userIdHash = Fr.fromBufferReduce(hexToBuffer(normalizedUserIdHashHex))
    const tpkMHash = hexToBuffer(normalizedTpkMHashHex)
    const signature = await this.signer.signApproval(validUntil, txIndex, userIdHash, tpkMHash)

    return { signature: signature.toString("base64"), validUntil, txIndex, userIdHash }
  }

  /**
   * Convert an ApproveResponse into an AppAttestFeePaymentMethod.
   */
  approvalToPaymentMethod(
    approval: ApproveResponse,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): AppAttestFeePaymentMethod {
    const signatureBytes = Array.from(Buffer.from(approval.signature, "base64"))
    return new AppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      signatureBytes,
      approval.validUntil,
      approval.txIndex,
      approval.userIdHash,
    )
  }
}
