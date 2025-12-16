import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { Capsule, HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import { GeneratorIndex } from "@aztec/constants"
import { EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { CAPSULE_SLOT } from "../utils/constants.js"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { encodeArguments, FunctionAbi, FunctionSelector } from "@aztec/stdlib/abi"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"

/** Default L1 chain ID to use when constructing txs (matches hardhat and anvil's default). */
export const DEFAULT_CHAIN_ID = 31337
/** Default protocol version to use. */
export const DEFAULT_VERSION = 1

/**
 * Entrypoint type based on conditions:
 * - !isEntrypointWithIntent && !isLazyValidation => entrypoint
 * - !isEntrypointWithIntent && isLazyValidation => entrypoint_lazy
 * - isEntrypointWithIntent && !isLazyValidation => entrypoint_with_intent
 * - isEntrypointWithIntent && isLazyValidation => entrypoint_with_intent_lazy
 */
type EntrypointType =
  | "entrypoint"
  | "entrypoint_lazy"
  | "entrypoint_with_intent"
  | "entrypoint_with_intent_lazy"

/**
 * Implementation for an entrypoint interface that follows the default entrypoint signature
 * for an account, which accepts an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */
export class ObsidionAccountEntrypoint implements EntrypointInterface {
  constructor(
    private address: AztecAddress,
    private authenticator: ObsidionAuthenticatorInterface,
    private chainId: number = DEFAULT_CHAIN_ID,
    private version: number = DEFAULT_VERSION,
  ) {}

  async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    // Initial request with calls, authWitnesses and capsules
    const { calls, authWitnesses, capsules, extraHashedArgs } = exec

    console.log(
      "[ObsidionAccountEntrypoint] calls: ",
      calls.map((c) => c.name),
    )

    // Global tx options
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    // Encode the calls for the app
    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)

    // Obtain the entrypoint hashed args, built from the app and fee encoded calls
    const appEncodedCallsHash = await appEncodedCalls.hash()

    // Determine entrypoint type based on conditions
    const isEntrypointWithIntent = authWitnesses.length > 0
    const isLazyValidation = this.authenticator.isLazyValidation()
    const entrypointType = this.getEntrypointType(isEntrypointWithIntent, isLazyValidation)

    console.log("[ObsidionAccountEntrypoint] isEntrypointWithIntent:", isEntrypointWithIntent)
    console.log("[ObsidionAccountEntrypoint] isLazyValidation:", isLazyValidation)
    console.log("[ObsidionAccountEntrypoint] entrypointType:", entrypointType)

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    if (isEntrypointWithIntent) {
      // Lazy validation flag: 0 = lazy, 1 = not lazy
      const lazyValidationFlag = isLazyValidation ? Fr.ZERO : Fr.ONE
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      const intentHashes = [...rawIntentHashes, ...Array(4 - rawIntentHashes.length).fill(Fr.ZERO)]

      abi = this.getEntrypointWithIntentAbi(entrypointType)
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [
          appEncodedCalls,
          feePaymentMethodOptions,
          intentHashes,
          !!cancellable,
        ]),
      )

      // Capsule format: [lazy_flag, app_hash, intent0, intent1, intent2, intent3]
      capsules.push(
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [
          lazyValidationFlag,
          appEncodedCallsHash,
          ...intentHashes,
        ]),
      )

      // Payload hash includes lazy validation flag at index 0
      payloadHash = await poseidon2HashWithSeparator(
        [lazyValidationFlag, appEncodedCallsHash, ...intentHashes],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi(entrypointType)
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [appEncodedCalls, feePaymentMethodOptions, !!cancellable]),
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
    }

    const combinedPayloadAuthWitness = await this.authenticator.createAuthWit(payloadHash)

    console.log(
      "combinedPayloadAuthWitness requestHash: ",
      combinedPayloadAuthWitness.requestHash.toString(),
    )

    // Assemble the tx request
    const txRequest = TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.address,
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext: new TxContext(this.chainId, this.version, gasSettings),
      argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
      authWitnesses: [...authWitnesses, combinedPayloadAuthWitness],
      capsules,
      salt: Fr.random(),
    })

    return txRequest
  }

  /**
   * Determine the entrypoint type based on conditions
   */
  private getEntrypointType(
    isEntrypointWithIntent: boolean,
    isLazyValidation: boolean,
  ): EntrypointType {
    if (!isEntrypointWithIntent && !isLazyValidation) {
      return "entrypoint"
    } else if (!isEntrypointWithIntent && isLazyValidation) {
      return "entrypoint_lazy"
    } else if (isEntrypointWithIntent && !isLazyValidation) {
      return "entrypoint_with_intent"
    } else {
      return "entrypoint_with_intent_lazy"
    }
  }

  /**
   * Get the ABI for entrypoint or entrypoint_lazy
   * Both have the same signature: (app_payload, fee_payment_method, cancellable)
   */
  private getEntrypointAbi(entrypointType: EntrypointType): FunctionAbi {
    const name = entrypointType === "entrypoint_lazy" ? "entrypoint_lazy" : "entrypoint"
    console.log("getEntrypointAbi: ", name)
    // return {
    //   name,
    //   ...BASE_ABI_PROPS,
    //   parameters: [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM],
    // } as unknown as FunctionAbi
    return getLazyEntrypointAbi()
  }

  /**
   * Get the ABI for entrypoint_with_intent or entrypoint_with_intent_lazy
   * Both have the same signature: (app_payload, fee_payment_method, intent_hashes, cancellable)
   */
  private getEntrypointWithIntentAbi(entrypointType: EntrypointType): FunctionAbi {
    const name =
      entrypointType === "entrypoint_with_intent_lazy"
        ? "entrypoint_with_intent_lazy"
        : "entrypoint_with_intent"
    return {
      name,
      ...BASE_ABI_PROPS,
      parameters: [
        APP_PAYLOAD_PARAM,
        FEE_PAYMENT_METHOD_PARAM,
        INTENT_HASHES_PARAM,
        CANCELLABLE_PARAM,
      ],
    } as unknown as FunctionAbi
  }
}

// Shared ABI type definitions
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
} as const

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
} as const

const FEE_PAYMENT_METHOD_PARAM = {
  name: "fee_payment_method",
  type: { kind: "integer", sign: "unsigned", width: 8 },
} as const

const INTENT_HASHES_PARAM = {
  name: "intent_hashes",
  type: { kind: "array", length: 4, type: { kind: "field" } },
} as const

const CANCELLABLE_PARAM = {
  name: "cancellable",
  type: { kind: "boolean" },
} as const

const BASE_ABI_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

function getLazyEntrypointAbi() {
  return {
    name: "entrypoint_lazy",
    isInitializer: false,
    functionType: "private",
    isInternal: false,
    isStatic: false,
    parameters: [
      {
        name: "app_payload",
        type: {
          kind: "struct",
          path: "authwit::entrypoint::app::AppPayload",
          fields: [
            {
              name: "function_calls",
              type: {
                kind: "array",
                length: 5,
                type: {
                  kind: "struct",
                  path: "authwit::entrypoint::function_call::FunctionCall",
                  fields: [
                    { name: "args_hash", type: { kind: "field" } },
                    {
                      name: "function_selector",
                      type: {
                        kind: "struct",
                        path: "authwit::aztec::protocol_types::abis::function_selector::FunctionSelector",
                        fields: [
                          {
                            name: "inner",
                            type: { kind: "integer", sign: "unsigned", width: 32 },
                          },
                        ],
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
                },
              },
            },
            { name: "tx_nonce", type: { kind: "field" } },
          ],
        },
        visibility: "public",
      },
      { name: "fee_payment_method", type: { kind: "integer", sign: "unsigned", width: 8 } },
      { name: "cancellable", type: { kind: "boolean" } },
    ],
    returnTypes: [],
    errorTypes: {},
  } as FunctionAbi
}
