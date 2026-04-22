import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Fee payment method for the MergeFPC contract (sponsor flow).
 *
 * This FPC verifies a Schnorr approval signature from the backend before
 * paying fees. The signature covers poseidon2(date, tx_index, user_id_hash, tpk_m_hash)
 * with the function selector as domain separator.
 */
export class AppAttestFeePaymentMethod {
    paymentContract;
    gasSettings;
    signature;
    date;
    txIndex;
    userIdHash;
    maxFee;
    constructor(
    /**
     * Address of the deployed MergeFPC contract.
     */
    paymentContract, 
    /**
     * Gas settings for fee computation.
     */
    gasSettings, 
    /**
     * 64-byte Schnorr signature from the backend.
     */
    signature, 
    /**
     * YYYYMMDD integer for the UTC date.
     */
    date, 
    /**
     * 0-based transaction index within the daily window.
     */
    txIndex, 
    /**
     * User ID hash as a Field value.
     */
    userIdHash, 
    /**
     * Optional max fee override. If not provided, uses gas settings fee limit.
     */
    maxFee) {
        this.paymentContract = paymentContract;
        this.gasSettings = gasSettings;
        this.signature = signature;
        this.date = date;
        this.txIndex = txIndex;
        this.userIdHash = userIdHash;
        this.maxFee = maxFee;
    }
    async getExecutionPayload() {
        console.log("maxfee v4:", this.maxFee);
        const feeLimit = this.maxFee !== undefined ? new Fr(this.maxFee) : this.gasSettings.getFeeLimit();
        const nonce = Fr.random();
        console.log("maxfee:", feeLimit);
        const selector = await FunctionSelector.fromSignature("fee_entrypoint_sponsor(u128,Field,[u8;64],u64,u16,Field)");
        return new ExecutionPayload([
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
                    new Fr(BigInt(this.date)),
                    new Fr(BigInt(this.txIndex)),
                    this.userIdHash,
                ],
                returnTypes: [],
            }),
        ], [], [], [], this.paymentContract);
    }
    // stub, to follow the interface
    getAsset() {
        // MergeFPC returns its own address — it pays in fee juice directly
        return Promise.resolve(this.paymentContract);
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=app_attest_fee_payment_method.js.map