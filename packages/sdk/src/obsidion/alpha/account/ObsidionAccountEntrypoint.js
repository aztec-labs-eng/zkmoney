import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding";
import { Capsule, ExecutionPayload, HashedValues, TxContext, TxExecutionRequest, } from "@aztec/stdlib/tx";
import { CAPSULE_SLOT } from "../../../utils/constants.js";
import { Fr } from "@aztec/aztec.js/fields";
import { encodeArguments, FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon";
import { DomainSeparator } from "@aztec/constants";
export const DEFAULT_CHAIN_ID = 31337;
export const DEFAULT_VERSION = 1;
const INTENT_HASHES_LEN = 4;
export class ObsidionAccountEntrypoint {
    address;
    authProvider;
    chainId;
    version;
    constructor(address, authProvider, chainId = DEFAULT_CHAIN_ID, version = DEFAULT_VERSION) {
        this.address = address;
        this.authProvider = authProvider;
        this.chainId = chainId;
        this.version = version;
    }
    setAuthProvider(authProvider) {
        this.authProvider = authProvider;
    }
    async createTxExecutionRequest(exec, gasSettings, chainInfo, options) {
        const { isSetup, setupParams } = options;
        const { calls, authWitnesses, capsules, extraHashedArgs } = exec;
        const { cancellable, txNonce, feePaymentMethodOptions } = options;
        const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce);
        const appEncodedCallsHash = await appEncodedCalls.hash();
        const hasIntents = authWitnesses.length > 0;
        const entrypointType = this.getEntrypointType(hasIntents, isSetup);
        let payloadHash;
        let entrypointHashedArgs;
        let abi;
        if (hasIntents) {
            const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? [];
            const intentHashes = [
                ...rawIntentHashes,
                ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
            ];
            abi = this.getEntrypointWithIntentAbi(entrypointType);
            const abiArgs = this.buildArgsWithIntent(appEncodedCalls, feePaymentMethodOptions, intentHashes, !!cancellable, isSetup, setupParams);
            const encodedArgs = encodeArguments(abi, abiArgs);
            entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs);
            capsules.push(new Capsule(this.address, new Fr(CAPSULE_SLOT), [appEncodedCallsHash, ...intentHashes]));
            payloadHash = await poseidon2HashWithSeparator([appEncodedCallsHash, ...intentHashes], DomainSeparator.SIGNATURE_PAYLOAD);
        }
        else {
            abi = this.getEntrypointAbi(entrypointType);
            const abiArgs = this.buildArgs(appEncodedCalls, feePaymentMethodOptions, !!cancellable, isSetup, setupParams);
            const encodedArgs = encodeArguments(abi, abiArgs);
            entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs);
            payloadHash = appEncodedCallsHash;
        }
        const combinedPayloadAuthWitness = await this.authProvider.createAuthWit(payloadHash);
        const txContext = new TxContext(this.chainId, this.version, gasSettings);
        return TxExecutionRequest.from({
            firstCallArgsHash: entrypointHashedArgs.hash,
            origin: this.address,
            functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
            txContext,
            argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
            authWitnesses: [...authWitnesses, combinedPayloadAuthWitness],
            capsules,
            salt: Fr.random(),
        });
    }
    buildArgs(appEncodedCalls, feePaymentMethodOptions, cancellable, isSetup, setupParams) {
        const baseArgs = [appEncodedCalls, feePaymentMethodOptions, cancellable];
        if (isSetup) {
            if (!setupParams) {
                throw new Error("Setup params required for setup tx but not provided.");
            }
            return [...baseArgs, Array.from(setupParams.pubkeyX), Array.from(setupParams.pubkeyY)];
        }
        return baseArgs;
    }
    buildArgsWithIntent(appEncodedCalls, feePaymentMethodOptions, intentHashes, cancellable, isSetup, setupParams) {
        const baseArgs = [appEncodedCalls, feePaymentMethodOptions, intentHashes, cancellable];
        if (isSetup) {
            if (!setupParams) {
                throw new Error("Setup params required for setup tx but not provided.");
            }
            return [...baseArgs, Array.from(setupParams.pubkeyX), Array.from(setupParams.pubkeyY)];
        }
        return baseArgs;
    }
    async wrapExecutionPayload(exec, _chainInfo, options) {
        const { authWitnesses, capsules, extraHashedArgs, feePayer } = exec;
        const callData = await this.buildEntrypointCallData(exec, options);
        const entrypointCall = FunctionCall.from({
            name: callData.abi.name,
            to: this.address,
            selector: callData.functionSelector,
            type: callData.abi.functionType,
            hideMsgSender: false,
            isStatic: callData.abi.isStatic,
            args: callData.encodedArgs,
            returnTypes: callData.abi.returnTypes,
        });
        return new ExecutionPayload([entrypointCall], [callData.payloadAuthWitness, ...authWitnesses], capsules, [...callData.encodedCalls.hashedArguments, ...extraHashedArgs], feePayer ?? this.address);
    }
    async buildEntrypointCallData(exec, options) {
        const { calls, authWitnesses } = exec;
        const { cancellable, txNonce, feePaymentMethodOptions } = options;
        const encodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce);
        const appEncodedCallsHash = await encodedCalls.hash();
        const hasIntents = authWitnesses.length > 0;
        const isSetup = false;
        const entrypointType = this.getEntrypointType(hasIntents, isSetup);
        let abi;
        let args;
        let payloadHash;
        if (hasIntents) {
            const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? [];
            const intentHashes = [
                ...rawIntentHashes,
                ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
            ];
            abi = this.getEntrypointWithIntentAbi(entrypointType);
            args = this.buildArgsWithIntent(encodedCalls, feePaymentMethodOptions, intentHashes, !!cancellable, false);
            payloadHash = await poseidon2HashWithSeparator([appEncodedCallsHash, ...intentHashes], DomainSeparator.SIGNATURE_PAYLOAD);
        }
        else {
            abi = this.getEntrypointAbi(entrypointType);
            args = this.buildArgs(encodedCalls, feePaymentMethodOptions, !!cancellable, false);
            payloadHash = appEncodedCallsHash;
        }
        const encodedArgs = encodeArguments(abi, args);
        const functionSelector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters);
        const payloadAuthWitness = await this.authProvider.createAuthWit(payloadHash);
        return { encodedCalls, abi, encodedArgs, functionSelector, payloadAuthWitness };
    }
    getEntrypointType(hasIntents, isSetup) {
        if (isSetup) {
            return hasIntents ? "entrypoint_setup_with_intent" : "entrypoint_setup";
        }
        return hasIntents ? "entrypoint_with_intent" : "entrypoint";
    }
    getEntrypointAbi(entrypointType) {
        const isSetup = entrypointType === "entrypoint_setup";
        const parameters = isSetup
            ? [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM, PUB_KEY_X_PARAM, PUB_KEY_Y_PARAM]
            : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM];
        return { name: entrypointType, ...BASE_ABI_PROPS, parameters };
    }
    getEntrypointWithIntentAbi(entrypointType) {
        const isSetup = entrypointType === "entrypoint_setup_with_intent";
        const parameters = isSetup
            ? [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, INTENT_HASHES_PARAM, CANCELLABLE_PARAM, PUB_KEY_X_PARAM, PUB_KEY_Y_PARAM]
            : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, INTENT_HASHES_PARAM, CANCELLABLE_PARAM];
        return { name: entrypointType, ...BASE_ABI_PROPS, parameters };
    }
}
const FUNCTION_CALL_TYPE = {
    kind: "struct",
    path: "authwit::entrypoint::function_call::FunctionCall",
    fields: [
        { name: "args_hash", type: { kind: "field" } },
        {
            name: "function_selector",
            type: {
                kind: "struct",
                path: "authwit::aztec::protocol_types::abis::function_selector::FunctionSelector",
                fields: [{ name: "inner", type: { kind: "integer", sign: "unsigned", width: 32 } }],
            },
        },
        {
            name: "target_address",
            type: {
                kind: "struct",
                path: "authwit::aztec::protocol_types::address::AztecAddress",
                fields: [{ name: "inner", type: { kind: "field" } }],
            },
        },
        { name: "is_public", type: { kind: "boolean" } },
        { name: "hide_msg_sender", type: { kind: "boolean" } },
        { name: "is_static", type: { kind: "boolean" } },
    ],
};
const APP_PAYLOAD_PARAM = {
    name: "app_payload",
    type: {
        kind: "struct",
        path: "authwit::entrypoint::app::AppPayload",
        fields: [
            { name: "function_calls", type: { kind: "array", length: 5, type: FUNCTION_CALL_TYPE } },
            { name: "tx_nonce", type: { kind: "field" } },
        ],
    },
    visibility: "public",
};
const FEE_PAYMENT_METHOD_PARAM = {
    name: "fee_payment_method",
    type: { kind: "integer", sign: "unsigned", width: 8 },
};
const INTENT_HASHES_PARAM = {
    name: "intent_hashes",
    type: { kind: "array", length: 4, type: { kind: "field" } },
};
const CANCELLABLE_PARAM = {
    name: "cancellable",
    type: { kind: "boolean" },
};
const PUB_KEY_X_PARAM = {
    name: "pub_key_x",
    type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
};
const PUB_KEY_Y_PARAM = {
    name: "pub_key_y",
    type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
};
const BASE_ABI_PROPS = {
    isInitializer: false,
    functionType: "private",
    isInternal: false,
    isStatic: false,
    returnTypes: [],
    errorTypes: {},
};
//# sourceMappingURL=ObsidionAccountEntrypoint.js.map