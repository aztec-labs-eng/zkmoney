import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
export class ObsidionFeeJuicePaymentMethod {
    feePayer;
    gasSettings;
    constructor(
    /**
     * Address of the account that will pay the fee
     */
    feePayer, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings) {
        this.feePayer = feePayer;
        this.gasSettings = gasSettings;
    }
    async getExecutionPayload() {
        const feeLimit = this.gasSettings.getFeeLimit();
        const randomNonce = Fr.random();
        const selector = await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)");
        return new ExecutionPayload([
            FunctionCall.from({
                name: "fee_entrypoint_private",
                to: this.feePayer,
                selector,
                type: FunctionType.PRIVATE,
                isStatic: false,
                hideMsgSender: false,
                args: [feeLimit, randomNonce],
                returnTypes: [],
            }),
        ], [], [], [], this.feePayer);
    }
    getAsset() {
        throw new Error("Asset is not required for sponsored fpc.");
    }
    getFeePayer() {
        return Promise.resolve(this.feePayer);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=obsidion_feepayment_method.js.map