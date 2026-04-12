import { AppAttestFeePaymentMethod } from "@obsidion/sdk"
import { checkUserRateLimit } from "./rateLimiter.js"
import { ApprovalSigner } from "./approvalSigner.js"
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

  constructor(signer: ApprovalSigner) {
    this.signer = signer
  }

  /**
   * Approve a transaction for a user.
   *
   * Flow:
   * 1. Check rate limit
   * 2. Schnorr-sign the approval
   */
  async approveTransaction(
    userIdHashHex: string,
    tpkMHashHex: string,
    date?: number,
  ): Promise<ApproveResponse> {
    const normalizedUserIdHashHex = normalizeHex(userIdHashHex)
    const normalizedTpkMHashHex = normalizeHex(tpkMHashHex)

    // Use provided date or compute today's UTC date as YYYYMMDD
    if (date === undefined) {
      const { getUtcDateInt } = await import("../ObsidionFPC/ObsidionFPCService.js")
      date = getUtcDateInt()
    }

    // Get txIndex from rate limiter
    const txIndex = checkUserRateLimit(normalizedUserIdHashHex)
    if (txIndex === null) {
      throw new Error("Daily transaction limit exceeded")
    }

    // Sign the approval
    const userIdHash = Fr.fromBufferReduce(hexToBuffer(normalizedUserIdHashHex))
    const tpkMHash = hexToBuffer(normalizedTpkMHashHex)
    const signature = await this.signer.signApproval(date, txIndex, userIdHash, tpkMHash)

    return { signature: signature.toString("base64"), date, txIndex, userIdHash }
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
      approval.date,
      approval.txIndex,
      approval.userIdHash,
    )
  }
}
