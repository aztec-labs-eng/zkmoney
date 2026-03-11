import { AppAttestFeePaymentMethod, logger } from "@obsidion/sdk"
import { checkUserRateLimit } from "./rateLimiter.js"
import { ApprovalSigner } from "./approvalSigner.js"
import { p256 } from "@noble/curves/p256"
import { createHash } from "crypto"
import type { EnrollmentPortalClient } from "./enrollmentPortalClient.js"
import type { ApproveResponse } from "./types.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/aztec.js/addresses"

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
    const enrollment = await this.enrollmentClient.getEnrollment(
      `0x${userIdHashHex}` as `0x${string}`,
    )
    if (!enrollment || !enrollment.active) {
      throw new Error("User not enrolled")
    }

    // Use provided validUntil or compute: now + 5 minutes
    if (validUntil === undefined) {
      validUntil = Math.floor(Date.now() / 1000) + 300
    }

    // Get txIndex from rate limiter
    const txIndex = checkUserRateLimit(userIdHashHex)
    if (txIndex === null) {
      throw new Error("Daily transaction limit exceeded")
    }

    // Build 74-byte preimage: userIdHash(32) || tpkMHash(32) || validUntil(8 BE) || txIndex(2 BE)
    const preimage = Buffer.alloc(74)
    Buffer.from(userIdHashHex, "hex").copy(preimage, 0)
    Buffer.from(tpkMHashHex, "hex").copy(preimage, 32)
    preimage.writeBigUInt64BE(BigInt(validUntil), 64)
    preimage.writeUInt16BE(txIndex, 72)

    // SHA256 hash the preimage
    const hash = createHash("sha256").update(preimage).digest()

    // Reconstruct P256 public key from enrollment
    const pubkeyX = Buffer.from(enrollment.p256PubkeyX.slice(2), "hex")
    const pubkeyY = Buffer.from(enrollment.p256PubkeyY.slice(2), "hex")
    const pubkeyUncompressed = Buffer.concat([Buffer.from([0x04]), pubkeyX, pubkeyY])

    // Verify P256 signature
    const sigBytes = Buffer.from(p256SignatureHex, "hex")
    try {
      const valid = p256.verify(sigBytes, hash, pubkeyUncompressed)
      if (!valid) {
        throw new Error("Invalid P256 signature")
      }
    } catch (e: any) {
      throw new Error("Invalid P256 signature")
    }

    // Sign the approval
    const userIdHash = Buffer.from(userIdHashHex, "hex")
    const tpkMHash = Buffer.from(tpkMHashHex, "hex")
    const signature = await this.signer.signApproval(validUntil, txIndex, userIdHash, tpkMHash)

    logger.log(
      `Approved tx for user ${userIdHashHex}: validUntil=${validUntil}, txIndex=${txIndex}`,
    )

    return {
      signature: signature.toString("base64"),
      validUntil,
      txIndex,
      userIdHash: userIdHashHex,
    }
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
    const userIdHashBytes = Array.from(Buffer.from(approval.userIdHash, "hex"))
    return new AppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      signatureBytes,
      approval.validUntil,
      approval.txIndex,
      userIdHashBytes,
    )
  }
}
