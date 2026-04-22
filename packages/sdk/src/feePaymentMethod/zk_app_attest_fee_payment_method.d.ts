import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/foundation/curves/bn254";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Fee payment method for the ObsidionFPC contract (ZK sponsor flow).
 *
 * Eliminates backend trust by packaging a cached cert chain proof and a
 * per-tx Schnorr signature from the derived Grumpkin key.
 *
 * Layer 1 (cached): Recursive proof of Apple App Attest certificate chain,
 *   with public outputs [grumpkin_pk_x, grumpkin_pk_y].
 * Layer 2 (per-tx): Schnorr signature over poseidon2(date, tx_index,
 *   user_id_hash, tpk_m_hash) using the derived Grumpkin key.
 */
export declare class ZKAppAttestFeePaymentMethod implements FeePaymentMethod {
    /** Address of the deployed ObsidionFPC contract. */
    private paymentContract;
    /** Gas settings for fee computation. */
    protected gasSettings: GasSettings;
    /** Cert chain verification key (115 Fields). */
    private certChainVkey;
    /** Cert chain proof (500 Fields). */
    private certChainProof;
    /** Grumpkin public key X from cert chain proof output. */
    private grumpkinPkX;
    /** Grumpkin public key Y from cert chain proof output. */
    private grumpkinPkY;
    /** 64-byte Schnorr signature from derived Grumpkin key. */
    private signature;
    /** YYYYMMDD integer for the UTC date. */
    private date;
    /** 0-based transaction index within the daily window. */
    private txIndex;
    /** User ID hash as a Field value. */
    private userIdHash;
    /** Optional max fee override. If not provided, uses gas settings fee limit. */
    private maxFee?;
    constructor(
    /** Address of the deployed ObsidionFPC contract. */
    paymentContract: AztecAddress, 
    /** Gas settings for fee computation. */
    gasSettings: GasSettings, 
    /** Cert chain verification key (115 Fields). */
    certChainVkey: Fr[], 
    /** Cert chain proof (500 Fields). */
    certChainProof: Fr[], 
    /** Grumpkin public key X from cert chain proof output. */
    grumpkinPkX: Fr, 
    /** Grumpkin public key Y from cert chain proof output. */
    grumpkinPkY: Fr, 
    /** 64-byte Schnorr signature from derived Grumpkin key. */
    signature: number[], 
    /** YYYYMMDD integer for the UTC date. */
    date: number, 
    /** 0-based transaction index within the daily window. */
    txIndex: number, 
    /** User ID hash as a Field value. */
    userIdHash: Fr, 
    /** Optional max fee override. If not provided, uses gas settings fee limit. */
    maxFee?: bigint | undefined);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=zk_app_attest_fee_payment_method.d.ts.map