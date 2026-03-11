import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"

/**
 * Fee payment method for the AppAttestFPC contract.
 *
 * This FPC verifies a Schnorr approval signature from the backend before
 * paying fees. The signature covers SHA256(date || tx_index || user_id_hash).
 *
 * Unlike the standard FPC payment methods, this one passes the approval
 * fields (signature, date, tx_index, user_id_hash) directly to the entrypoint.
 */
export class AppAttestFeePaymentMethod implements FeePaymentMethod {
  constructor(
    /**
     * Address of the deployed AppAttestFPC contract.
     */
    private paymentContract: AztecAddress,
    /**
     * Gas settings for fee computation.
     */
    protected gasSettings: GasSettings,
    /**
     * 64-byte Schnorr signature from the backend.
     */
    private signature: number[],
    /**
     * Unix timestamp (seconds) when the approval expires.
     */
    private validUntil: number,
    /**
     * 0-based transaction index within the daily window.
     */
    private txIndex: number,
    /**
     * 32-byte user ID hash (SHA256 of P256 pubkey).
     */
    private userIdHash: number[],
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const feeLimit = this.gasSettings.getFeeLimit()
    const nonce = Fr.random()

    const selector = await FunctionSelector.fromSignature(
      "fee_entrypoint_private(u128,Field,[u8;64],u64,u16,[u8;32])",
    )

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_private",
          to: this.paymentContract,
          selector,
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [
            feeLimit,
            nonce,
            ...this.signature.map((byte) => new Fr(BigInt(byte))),
            new Fr(BigInt(this.validUntil)),
            new Fr(BigInt(this.txIndex)),
            ...this.userIdHash.map((byte) => new Fr(BigInt(byte))),
          ],
          returnTypes: [],
        }),
      ],
      [],
      [],
      [],
      this.paymentContract,
    )
  }

  // stub, to follow the interface
  getAsset(): Promise<AztecAddress> {
    // AppAttestFPC returns its own address — it pays in fee juice directly
    return Promise.resolve(this.paymentContract)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
