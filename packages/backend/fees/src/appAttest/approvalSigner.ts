import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { FieldLike } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"

// Must match ObsidionFPC's SPONSOR_SELECTOR (0xa5ab8191)
// Computed from FunctionSelector.fromSignature("fee_entrypoint_sponsor(u128,Field,[u8;64],u64,u16,Field)")
const DOM_SEP_APP_ATTEST_APPROVAL = 0xa5ab8191

/**
 * Signs approval messages for App Attest FPC transactions.
 *
 * Message format (must match lib.nr):
 *   hash = Poseidon2WithSeparator([validUntil, txIndex, userIdHash, tpkMHash], SPONSOR_SELECTOR)
 *   signature = schnorr.constructSignature(hash.toBeBytes(), privateKey)
 */
export class ApprovalSigner {
  private privateKey: GrumpkinScalar
  private schnorr: Schnorr

  constructor(privateKeyBytes: Buffer) {
    this.privateKey = GrumpkinScalar.fromBuffer(privateKeyBytes)
    this.schnorr = new Schnorr()
  }

  /**
   * Get the Grumpkin public key (x, y as 32-byte Buffers).
   */
  async getPublicKey(): Promise<{ x: Buffer; y: Buffer }> {
    const pubKey = await this.schnorr.computePublicKey(this.privateKey)
    const buf = pubKey.toBuffer()
    return {
      x: Buffer.from(buf.subarray(0, 32)),
      y: Buffer.from(buf.subarray(32, 64)),
    }
  }

  /**
   * Compute the Poseidon2 hash of approval fields as a 32-byte BE buffer.
   * Must match lib.nr's verify_app_attest_approval.
   */
  static async computeApprovalHash(
    validUntil: number,
    txIndex: number,
    userIdHash: Uint8Array | FieldLike,
    tpkMHash: Uint8Array | FieldLike,
  ): Promise<Buffer> {
    const uidField =
      userIdHash instanceof Uint8Array || Buffer.isBuffer(userIdHash)
        ? Fr.fromBufferReduce(Buffer.from(userIdHash))
        : userIdHash
    const tpkField =
      tpkMHash instanceof Uint8Array || Buffer.isBuffer(tpkMHash)
        ? Fr.fromBufferReduce(Buffer.from(tpkMHash))
        : tpkMHash

    const hashFr = await poseidon2HashWithSeparator(
      [BigInt(validUntil), BigInt(txIndex), uidField, tpkField],
      DOM_SEP_APP_ATTEST_APPROVAL,
    )

    // Fr.toBuffer() returns 32-byte BE
    return hashFr.toBuffer()
  }

  /**
   * Sign an approval message.
   *
   * @param validUntil - Unix timestamp (seconds) when the approval expires
   * @param txIndex    - 0-based transaction index within the daily window
   * @param userIdHash - 32-byte user ID hash (SHA256 of P256 pubkey)
   * @param tpkMHash   - 32-byte Poseidon2 hash of the user's master tagging public key
   * @returns 64-byte Schnorr signature
   */
  async signApproval(
    validUntil: number,
    txIndex: number,
    userIdHash: Uint8Array | FieldLike,
    tpkMHash: Uint8Array | FieldLike,
  ): Promise<Buffer> {
    const hash = await ApprovalSigner.computeApprovalHash(validUntil, txIndex, userIdHash, tpkMHash)
    const signature = await this.schnorr.constructSignature(hash, this.privateKey)
    return Buffer.from(signature.toBuffer())
  }
}
