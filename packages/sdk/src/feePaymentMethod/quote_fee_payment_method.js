import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Fee payment method for the FPCMultiAsset contract.
 *
 * Uses a quote-based model: the operator signs a Schnorr quote binding
 * (asset, amounts, expiry, user). The user pays via private-to-private
 * token transfer to the operator. No refund mechanism — the fee is fixed
 * at quote time.
 */
export class QuoteFPCFeePaymentMethod {
    paymentContract;
    operatorAddress;
    acceptedAsset;
    sender;
    wallet;
    gasSettings;
    aaPaymentAmount;
    validUntil;
    quoteSig;
    constructor(
    /** Address of the deployed FPCMultiAsset contract. */
    paymentContract, 
    /** Address of the operator who receives token payment. */
    operatorAddress, 
    /** Token address the user pays with (e.g. USDC). */
    acceptedAsset, 
    /** The user's Aztec address (msg_sender). */
    sender, 
    /** Wallet for creating auth witnesses. */
    wallet, 
    /** Gas settings for fee computation. */
    gasSettings, 
    /** Token payment amount from the quote. */
    aaPaymentAmount, 
    /** Unix timestamp (seconds) when the quote expires. */
    validUntil, 
    /** 64-byte Schnorr signature from the operator. */
    quoteSig) {
        this.paymentContract = paymentContract;
        this.operatorAddress = operatorAddress;
        this.acceptedAsset = acceptedAsset;
        this.sender = sender;
        this.wallet = wallet;
        this.gasSettings = gasSettings;
        this.aaPaymentAmount = aaPaymentAmount;
        this.validUntil = validUntil;
        this.quoteSig = quoteSig;
    }
    async getExecutionPayload() {
        const nonce = Fr.random();
        const fjFeeAmount = this.gasSettings.getFeeLimit();
        // Create auth witness for the token transfer (caller = FPC contract)
        const transferSelector = await FunctionSelector.fromSignature("transfer_private_to_private((Field),(Field),u128,Field)");
        const transferCall = FunctionCall.from({
            name: "transfer_private_to_private",
            to: this.acceptedAsset,
            selector: transferSelector,
            type: FunctionType.PRIVATE,
            isStatic: false,
            hideMsgSender: false,
            args: [
                this.sender.toField(),
                this.operatorAddress.toField(),
                new Fr(this.aaPaymentAmount),
                nonce,
            ],
            returnTypes: [],
        });
        const authWit = await this.wallet.createAuthWit(this.sender, {
            caller: this.paymentContract,
            call: transferCall,
        });
        // Build fee_entrypoint_quote call
        const feeSelector = await FunctionSelector.fromSignature("fee_entrypoint_quote((Field),Field,u128,u128,u64,[u8;64])");
        const feeCall = FunctionCall.from({
            name: "fee_entrypoint_quote",
            to: this.paymentContract,
            selector: feeSelector,
            type: FunctionType.PRIVATE,
            isStatic: false,
            hideMsgSender: false,
            args: [
                this.acceptedAsset.toField(),
                nonce,
                fjFeeAmount,
                new Fr(this.aaPaymentAmount),
                new Fr(this.validUntil),
                ...this.quoteSig.map((byte) => new Fr(BigInt(byte))),
            ],
            returnTypes: [],
        });
        return new ExecutionPayload([feeCall], [authWit], [], [], this.paymentContract);
    }
    getAsset() {
        return Promise.resolve(this.acceptedAsset);
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=quote_fee_payment_method.js.map