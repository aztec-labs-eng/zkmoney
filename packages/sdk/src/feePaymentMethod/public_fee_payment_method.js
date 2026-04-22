import { SetPublicAuthwitContractInteraction } from "@aztec/aztec.js/authorization";
import { ContractFunctionInteraction } from "@aztec/aztec.js/contracts";
import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector, FunctionType, decodeFromAbi, } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Holds information about how the fee for a transaction is to be paid.
 */
export class PublicFeePaymentMethod {
    paymentContract;
    sender;
    wallet;
    gasSettings;
    assetPromise = null;
    constructor(
    /**
     * Address which will hold the fee payment.
     */
    paymentContract, 
    /**
     * An auth witness provider to authorize fee payments
     */
    sender, 
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    wallet, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings) {
        this.paymentContract = paymentContract;
        this.sender = sender;
        this.wallet = wallet;
        this.gasSettings = gasSettings;
    }
    /**
     * The asset used to pay the fee.
     * @returns The asset used to pay the fee.
     */
    async getAsset() {
        if (!this.assetPromise) {
            const abi = {
                name: "get_accepted_asset",
                functionType: FunctionType.PRIVATE,
                isOnlySelf: false,
                isStatic: false,
                parameters: [],
                returnTypes: [
                    {
                        kind: "struct",
                        path: "authwit::aztec::protocol_types::address::aztec_address::AztecAddress",
                        fields: [
                            {
                                name: "inner",
                                type: {
                                    kind: "field",
                                },
                            },
                        ],
                    },
                ],
                errorTypes: {},
                isInitializer: false,
            };
            const interaction = new ContractFunctionInteraction(this.wallet, this.paymentContract, abi, []);
            const executionPayload = await interaction.request();
            this.assetPromise = this.wallet
                .simulateTx(executionPayload, {
                from: this.sender,
                skipFeeEnforcement: true,
            })
                .then((simulationResult) => {
                // const privateReturnValues = simulationResult.getPrivateReturnValues()
                // console.log("privateReturnValues: public: ", JSON.stringify(privateReturnValues, null, 2))
                // console.log(
                //   "privateReturnValues.nested: public: ",
                //   JSON.stringify(privateReturnValues.nested, null, 2),
                // )
                // if (!privateReturnValues) {
                //   throw new Error("getPrivateReturnValues() returned null or undefined")
                // }
                // if (!privateReturnValues.nested || privateReturnValues.nested.length === 0) {
                //   throw new Error("privateReturnValues.nested is empty or undefined")
                // }
                // // When called through an account entrypoint, return values are at nested[1]
                // // (nested[0] is the account entrypoint itself)
                // // Try nested[1] first, fallback to nested[0] if needed
                // const rawReturnValues =
                //   privateReturnValues.nested[1]?.values || privateReturnValues.nested[0]?.values
                // console.log("rawReturnValues: public: ", JSON.stringify(rawReturnValues, null, 2))
                // if (!rawReturnValues) {
                //   throw new Error("rawReturnValues is null or undefined at both nested[0] and nested[1]")
                // }
                // for now i am going to keep the commented code above included, the reason for this is the whole
                // thing is flaky, sometimes nested[0]?.value is null, this throws an exception.
                // however, when logged i have never experienced this to be the case ( it being null ), so i am not sure
                // what is causing this flakyness.
                // It would be nice if the return for rawReturnValues, was checked before decodeFromABI is called.
                // maybe it is a race condition?
                // const rawReturnValues = privateReturnValues.nested[0].values
                // const decoded = decodeFromAbi(abi.returnTypes, rawReturnValues)
                // return decoded
                const rawReturnValues = simulationResult.getPrivateReturnValues().nested[0].values;
                return decodeFromAbi(abi.returnTypes, rawReturnValues);
            })
                .catch((error) => {
                console.error("Error in getAsset simulation: ", error);
                throw error;
            });
        }
        return this.assetPromise;
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    /**
     * Creates an execution payload to pay the fee using a public function through an FPC in the desired asset
     * @param gasSettings - The gas settings.
     * @returns An execution payload that contains the required function calls.
     */
    async getExecutionPayload() {
        const txNonce = Fr.random();
        const maxFee = this.gasSettings.getFeeLimit();
        const intent = {
            caller: this.paymentContract,
            call: FunctionCall.from({
                name: "transfer_public_to_public",
                args: [this.sender.toField(), this.paymentContract.toField(), maxFee, txNonce],
                selector: await FunctionSelector.fromSignature("transfer_public_to_public((Field),(Field),u128,Field)"),
                type: FunctionType.PUBLIC,
                isStatic: false,
                hideMsgSender: false /** The target function performs an authwit check, so msg_sender is needed */,
                to: await this.getAsset(),
                returnTypes: [],
            }),
        };
        const setPublicAuthWitInteraction = await SetPublicAuthwitContractInteraction.create(this.wallet, this.sender, intent, true);
        return new ExecutionPayload([
            ...(await setPublicAuthWitInteraction.request()).calls,
            FunctionCall.from({
                name: "fee_entrypoint_public",
                to: this.paymentContract,
                selector: await FunctionSelector.fromSignature("fee_entrypoint_public(u128,Field)"),
                type: FunctionType.PRIVATE,
                hideMsgSender: false,
                isStatic: false,
                args: [maxFee, txNonce],
                returnTypes: [],
            }),
        ], [], [], [], this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=public_fee_payment_method.js.map