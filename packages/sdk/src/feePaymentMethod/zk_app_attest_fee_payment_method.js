import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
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
export class ZKAppAttestFeePaymentMethod {
    paymentContract;
    gasSettings;
    certChainVkey;
    certChainProof;
    grumpkinPkX;
    grumpkinPkY;
    signature;
    date;
    txIndex;
    userIdHash;
    maxFee;
    constructor(
    /** Address of the deployed ObsidionFPC contract. */
    paymentContract, 
    /** Gas settings for fee computation. */
    gasSettings, 
    /** Cert chain verification key (115 Fields). */
    certChainVkey, 
    /** Cert chain proof (500 Fields). */
    certChainProof, 
    /** Grumpkin public key X from cert chain proof output. */
    grumpkinPkX, 
    /** Grumpkin public key Y from cert chain proof output. */
    grumpkinPkY, 
    /** 64-byte Schnorr signature from derived Grumpkin key. */
    signature, 
    /** YYYYMMDD integer for the UTC date. */
    date, 
    /** 0-based transaction index within the daily window. */
    txIndex, 
    /** User ID hash as a Field value. */
    userIdHash, 
    /** Optional max fee override. If not provided, uses gas settings fee limit. */
    maxFee) {
        this.paymentContract = paymentContract;
        this.gasSettings = gasSettings;
        this.certChainVkey = certChainVkey;
        this.certChainProof = certChainProof;
        this.grumpkinPkX = grumpkinPkX;
        this.grumpkinPkY = grumpkinPkY;
        this.signature = signature;
        this.date = date;
        this.txIndex = txIndex;
        this.userIdHash = userIdHash;
        this.maxFee = maxFee;
    }
    async getExecutionPayload() {
        let feeLimit;
        if (this.maxFee !== undefined) {
            // Convert bigint to hex string for reliable Fr construction (Hermes bigint compat)
            const hexStr = "0x" + this.maxFee.toString(16);
            feeLimit = Fr.fromHexString(hexStr);
        }
        else {
            feeLimit = this.gasSettings.getFeeLimit();
        }
        const nonce = Fr.random();
        const selector = await FunctionSelector.fromSignature("fee_entrypoint_sponsor_zk(u128,Field,[Field;115],[Field;500],Field,Field,[u8;64],u64,u16,Field)");
        return new ExecutionPayload([
            FunctionCall.from({
                name: "fee_entrypoint_sponsor_zk",
                to: this.paymentContract,
                selector,
                type: FunctionType.PRIVATE,
                isStatic: false,
                hideMsgSender: false,
                args: [
                    feeLimit,
                    nonce,
                    ...this.certChainVkey,
                    ...this.certChainProof,
                    this.grumpkinPkX,
                    this.grumpkinPkY,
                    ...this.signature.map((byte) => new Fr(BigInt(byte))),
                    new Fr(BigInt(this.date)),
                    new Fr(BigInt(this.txIndex)),
                    this.userIdHash,
                ],
                returnTypes: [],
            }),
        ], [], [], [], this.paymentContract);
    }
    getAsset() {
        return Promise.resolve(this.paymentContract);
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=zk_app_attest_fee_payment_method.js.map