import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/curves/bn254"
import { SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  SPONSOR_ZK_ENTRYPOINT_SIGNATURE,
  toOnChainCertChainProof,
} from "./app_attest_vkey.js"

/**
 * Fee payment method for the ObsidionFPC contract (ZK sponsor flow).
 *
 * Eliminates backend trust by packaging a cached cert chain proof and a
 * per-tx Schnorr signature from the derived Grumpkin key.
 *
 * Layer 1 (cached): Recursive proof of Apple App Attest certificate chain,
 *   with public outputs [grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash].
 * Layer 2 (per-tx): Schnorr signature over poseidon2(date, tx_index,
 *   tpk_m_hash) using the derived Grumpkin key.
 */
export class ZKAppAttestFeePaymentMethod implements FeePaymentMethod {
  constructor(
    /** Address of the deployed ObsidionFPC contract. */
    private paymentContract: AztecAddress,
    /** Gas settings for fee computation. */
    protected gasSettings: GasSettings,
    /** Cert chain verification key (115 Fields). */
    private certChainVkey: Fr[],
    /** Cert chain proof (458 on-chain Fields; may be longer before truncation). */
    private certChainProof: Fr[],
    /** Grumpkin public key X from cert chain proof output. */
    private grumpkinPkX: Fr,
    /** Grumpkin public key Y from cert chain proof output. */
    private grumpkinPkY: Fr,
    /** Root CA hash (3rd public output of cert chain proof). */
    private rootCaHash: Fr,
    /** Tagging public key hash (4th public output of cert chain proof). */
    private tpkMHash: Fr,
    /** 64-byte Schnorr signature from derived Grumpkin key. */
    private signature: number[],
    /** YYYYMMDD integer for the UTC date. */
    private date: number,
    /** 0-based transaction index within the daily window. */
    private txIndex: number,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const selector = await FunctionSelector.fromSignature(SPONSOR_ZK_ENTRYPOINT_SIGNATURE)
    const onChainProof = toOnChainCertChainProof(this.certChainProof)

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_sponsor_zk",
          to: this.paymentContract,
          selector,
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [
            ...this.certChainVkey,
            ...onChainProof,
            this.grumpkinPkX,
            this.grumpkinPkY,
            this.rootCaHash,
            this.tpkMHash,
            ...new SchnorrSignature(Buffer.from(this.signature)).toLimbFields(),
            new Fr(BigInt(this.date)),
            new Fr(BigInt(this.txIndex)),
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

  getAsset(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
