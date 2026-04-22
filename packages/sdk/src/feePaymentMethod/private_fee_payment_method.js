import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { fetchAcceptedAsset } from "./fetchAsset.js";
// We have this version as im often getting the error about no return values for get_accepted_asset.
/**
 * Holds information about how the fee for a transaction is to be paid.
 */
export class PrivateFeePaymentMethod {
    paymentContract;
    sender;
    wallet;
    gasSettings;
    setMaxFeeToOne;
    assetPromise = null;
    constructor(
    /**
     * Address which will hold the fee payment.
     */
    paymentContract, 
    /**
     * Address of the account that will pay the fee
     */
    sender, 
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    wallet, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings, 
    /**
     * If true, the max fee will be set to 1.
     * TODO(#7694): Remove this param once the lacking feature in TXE is implemented.
     */
    setMaxFeeToOne = false) {
        this.paymentContract = paymentContract;
        this.sender = sender;
        this.wallet = wallet;
        this.gasSettings = gasSettings;
        this.setMaxFeeToOne = setMaxFeeToOne;
    }
    /**
     * The asset used to pay the fee.
     * @returns The asset used to pay the fee.
     */
    async getAsset() {
        if (!this.assetPromise) {
            this.assetPromise = fetchAcceptedAsset(this.wallet, this.paymentContract, this.sender).catch((error) => {
                this.assetPromise = null;
                throw error;
            });
        }
        return this.assetPromise;
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    /**
     * Creates an execution payload to pay the fee using a private function through an FPC in the desired asset
     * @param gasSettings - The gas settings.
     * @returns An execution payload that contains the required function calls and auth witnesses.
     */
    async getExecutionPayload() {
        // We assume 1:1 exchange rate between fee juice and token. But in reality you would need to convert feeLimit
        // (maxFee) to be in token denomination.
        const maxFee = this.setMaxFeeToOne ? Fr.ONE : this.gasSettings.getFeeLimit();
        const txNonce = Fr.random();
        const witness = await this.wallet.createAuthWit(this.sender, {
            caller: this.paymentContract,
            call: FunctionCall.from({
                name: "transfer_private_to_public",
                args: [this.sender.toField(), this.paymentContract.toField(), maxFee, txNonce],
                selector: await FunctionSelector.fromSignature("transfer_private_to_public((Field),(Field),u128,Field)"),
                type: FunctionType.PRIVATE,
                hideMsgSender: false,
                isStatic: false,
                to: await this.getAsset(),
                returnTypes: [],
            }),
        });
        return new ExecutionPayload([
            FunctionCall.from({
                name: "fee_entrypoint_private",
                to: this.paymentContract,
                selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
                type: FunctionType.PRIVATE,
                hideMsgSender: false,
                isStatic: false,
                args: [maxFee, txNonce],
                returnTypes: [],
            }),
        ], [witness], [], [], this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=private_fee_payment_method.js.map