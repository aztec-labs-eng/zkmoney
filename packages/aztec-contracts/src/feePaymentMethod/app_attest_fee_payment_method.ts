import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { FieldLike } from "@aztec/aztec.js/abi"

/**
 * Fee payment method for the MergeFPC contract (sponsor flow).
 *
 * This FPC verifies a Schnorr approval signature from the backend before
 * paying fees. The signature covers poseidon2(valid_until, tx_index, user_id_hash, tpk_m_hash)
 * with the function selector as domain separator.
 */
export class AppAttestFeePaymentMethod implements FeePaymentMethod {
  constructor(
    /**
     * Address of the deployed MergeFPC contract.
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
     * User ID hash as a Field value.
     */
    private userIdHash: Fr,
    /**
     * Optional max fee override. If not provided, uses gas settings fee limit.
     */
    private maxFee?: bigint,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    console.log("maxfee v4:", this.maxFee)
    const feeLimit =
      this.maxFee !== undefined ? new Fr(this.maxFee) : this.gasSettings.getFeeLimit()
    const nonce = Fr.random()

    console.log("maxfee:", feeLimit)

    const selector = await FunctionSelector.fromSignature(
      "fee_entrypoint_sponsor(u128,Field,[u8;64],u64,u16,Field)",
    )

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_sponsor",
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
            this.userIdHash,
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
    // MergeFPC returns its own address — it pays in fee juice directly
    return Promise.resolve(this.paymentContract)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
