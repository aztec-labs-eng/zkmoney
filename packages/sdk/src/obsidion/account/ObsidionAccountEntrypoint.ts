import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import {
  Capsule,
  ExecutionPayload,
  HashedValues,
  TxContext,
  TxExecutionRequest,
} from "@aztec/stdlib/tx"
import { ChainInfo, EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { CAPSULE_SLOT } from "../../utils/constants.js"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { encodeArguments, FunctionAbi, FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { ObsidionAuthenticatorInterface } from "../authenticators/interfaces.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DomainSeparator } from "@aztec/constants"

/** Default L1 chain ID to use when constructing txs (matches hardhat and anvil's default). */
export const DEFAULT_CHAIN_ID = 31337
/** Default protocol version to use. */
export const DEFAULT_VERSION = 1

const INTENT_HASHES_LEN = 4

/**
 * Entrypoint types after nuke-lazy refactor:
 * - entrypoint: Normal tx for initialized accounts
 * - entrypoint_with_intent: Normal tx with authwit support
 * - entrypoint_setup: First tx that initializes account
 * - entrypoint_setup_with_intent: First tx with authwit support
 */
type EntrypointType =
  | "entrypoint"
  | "entrypoint_with_intent"
  | "entrypoint_setup"
  | "entrypoint_setup_with_intent"

/**
 * Setup parameters for entrypoint_setup.
 * Contains authenticator address and pubkey to install.
 */
export interface SetupParams {
  authenticatorAddress: AztecAddress
  pubkeyX: Buffer // 32 bytes
  pubkeyY: Buffer // 32 bytes
}

/**
 * Extended options for createTxExecutionRequest.
 * Adds isSetup flag and optional setupParams.
 */
export interface ObsidionEntrypointOptions extends DefaultAccountEntrypointOptions {
  /**
   * Whether this is a setup transaction (first tx for uninitialized account).
   * Determined by account via getIsInitializedCached().
   */
  isSetup: boolean

  /**
   * Setup parameters for entrypoint_setup (only needed when isSetup=true).
   * Contains authenticator address and pubkey to install.
   */
  setupParams?: SetupParams
}

/**
 * Implementation for an entrypoint interface that follows the default entrypoint signature
 * for an account, which accepts an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 *
 * Simplified after nuke-lazy: isSetup and setupParams passed directly in options.
 */
export class ObsidionAccountEntrypoint implements EntrypointInterface {
  constructor(
    private address: AztecAddress,
    private authenticator: ObsidionAuthenticatorInterface,
    private chainId: number = DEFAULT_CHAIN_ID,
    private version: number = DEFAULT_VERSION,
  ) {}

  setAuthenticator(authenticator: ObsidionAuthenticatorInterface) {
    this.authenticator = authenticator
  }

  /**
   * Create tx execution request.
   *
   * @param exec - Execution payload with calls
   * @param gasSettings - Gas settings
   * @param options - Options including isSetup flag and optional setupParams
   */
  async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    chainInfo: ChainInfo, // TODO: i dont want this here
    options: ObsidionEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    const { isSetup, setupParams } = options
    // Initial request with calls, authWitnesses and capsules
    const { calls, authWitnesses, capsules, extraHashedArgs } = exec

    console.log(
      "[Entrypoint] exec.calls: ",
      calls.map((c) => c.name),
    )

    // Global tx options
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    // Encode the calls for the app
    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)

    // Obtain the entrypoint hashed args, built from the app and fee encoded calls
    const appEncodedCallsHash = await appEncodedCalls.hash()

    // Determine entrypoint type based on conditions
    const hasIntents = authWitnesses.length > 0
    const entrypointType = this.getEntrypointType(hasIntents, isSetup)

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    if (hasIntents) {
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      const intentHashes = [
        ...rawIntentHashes,
        ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
      ]

      abi = this.getEntrypointWithIntentAbi(entrypointType)

      const abiArgs = this.buildArgsWithIntent(
        appEncodedCalls,
        feePaymentMethodOptions,
        intentHashes,
        !!cancellable,
        isSetup,
        setupParams,
      )

      const encodedArgs = encodeArguments(abi, abiArgs)
      entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)

      // Capsule format: [app_hash, intent0, intent1, intent2, intent3]
      capsules.push(
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [appEncodedCallsHash, ...intentHashes]),
      )

      // Payload hash binds the tx app call hash and the intent hashes into one signature challenge.
      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        DomainSeparator.SIGNATURE_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi(entrypointType)

      const abiArgs = this.buildArgs(
        appEncodedCalls,
        feePaymentMethodOptions,
        !!cancellable,
        isSetup,
        setupParams,
      )
      const encodedArgs = encodeArguments(abi, abiArgs)
      entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)
      payloadHash = appEncodedCallsHash
    }

    const combinedPayloadAuthWitness = await this.authenticator.createAuthWit(payloadHash)

    try {
      const txContext = new TxContext(this.chainId, this.version, gasSettings)

      const txRequest = TxExecutionRequest.from({
        firstCallArgsHash: entrypointHashedArgs.hash,
        origin: this.address,
        functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
        txContext,
        argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
        authWitnesses: [...authWitnesses, combinedPayloadAuthWitness],
        capsules,
        salt: Fr.random(),
      })

      return txRequest
    } catch (txError: any) {
      console.error("[Entrypoint] ERROR creating TxExecutionRequest:", txError?.message ?? txError)
      console.error("[Entrypoint] ERROR stack:", txError?.stack)
      throw txError
    }
  }

  /**
   * Build args for non-intent entrypoints
   */
  private buildArgs(
    appEncodedCalls: EncodedAppEntrypointCalls,
    feePaymentMethodOptions: any,
    cancellable: boolean,
    isSetup: boolean,
    setupParams?: SetupParams,
  ): any[] {
    const baseArgs = [appEncodedCalls, feePaymentMethodOptions, cancellable]

    if (isSetup) {
      if (!setupParams) {
        throw new Error("Setup params required for setup tx but not provided.")
      }
      // entrypoint_setup: (app_payload, fee_payment_method, cancellable, authenticator_address, pub_key_x, pub_key_y)
      return [
        ...baseArgs,
        setupParams.authenticatorAddress,
        Array.from(setupParams.pubkeyX),
        Array.from(setupParams.pubkeyY),
      ]
    }

    // entrypoint: (app_payload, fee_payment_method, cancellable)
    return baseArgs
  }

  async wrapExecutionPayload(
    exec: ExecutionPayload,
    options: DefaultAccountEntrypointOptions,
  ): Promise<ExecutionPayload> {
    const { authWitnesses, capsules, extraHashedArgs, feePayer } = exec
    const callData = await this.buildEntrypointCallData(exec, options)

    // Build the entrypoint function call
    const entrypointCall = FunctionCall.from({
      name: callData.abi.name,
      to: this.address,
      selector: callData.functionSelector,
      type: callData.abi.functionType,
      hideMsgSender: false,
      isStatic: callData.abi.isStatic,
      args: callData.encodedArgs,
      returnTypes: callData.abi.returnTypes,
    })

    return new ExecutionPayload(
      [entrypointCall],
      [callData.payloadAuthWitness, ...authWitnesses],
      capsules,
      [...callData.encodedCalls.hashedArguments, ...extraHashedArgs],
      feePayer ?? this.address,
    )
  }

  // **
  //  * Builds the shared data needed for both creating a tx execution request and wrapping an execution payload.
  //  * This includes encoding calls, building entrypoint arguments, and creating the authwitness.
  //  */
  private async buildEntrypointCallData(
    exec: ExecutionPayload,
    options: DefaultAccountEntrypointOptions,
  ) {
    const { calls, authWitnesses } = exec
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    // Encode the calls for the app
    const encodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)
    const appEncodedCallsHash = await encodedCalls.hash()

    // Determine if we have intents
    const hasIntents = authWitnesses.length > 0

    // For wrapExecutionPayload, we're wrapping an existing payload, so isSetup should be false
    // (setup only happens in createTxExecutionRequest)
    const isSetup = false
    const entrypointType = this.getEntrypointType(hasIntents, isSetup)

    let abi: FunctionAbi
    let args: any[]
    let payloadHash: Fr

    if (hasIntents) {
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      const intentHashes = [
        ...rawIntentHashes,
        ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
      ]

      abi = this.getEntrypointWithIntentAbi(entrypointType)
      args = this.buildArgsWithIntent(
        encodedCalls,
        feePaymentMethodOptions,
        intentHashes,
        !!cancellable,
        false, // isSetup
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        DomainSeparator.SIGNATURE_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi(entrypointType)
      args = this.buildArgs(
        encodedCalls,
        feePaymentMethodOptions,
        !!cancellable,
        false, // isSetup
      )
      payloadHash = appEncodedCallsHash
    }

    const encodedArgs = encodeArguments(abi, args)
    const functionSelector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
    const payloadAuthWitness = await this.authenticator.createAuthWit(payloadHash)

    return {
      encodedCalls,
      abi,
      encodedArgs,
      functionSelector,
      payloadAuthWitness,
    }
  }

  /**
   * Build args for intent entrypoints
   */
  private buildArgsWithIntent(
    appEncodedCalls: EncodedAppEntrypointCalls,
    feePaymentMethodOptions: any,
    intentHashes: Fr[],
    cancellable: boolean,
    isSetup: boolean,
    setupParams?: SetupParams,
  ): any[] {
    const baseArgs = [appEncodedCalls, feePaymentMethodOptions, intentHashes, cancellable]

    if (isSetup) {
      if (!setupParams) {
        throw new Error("Setup params required for setup tx but not provided.")
      }
      // entrypoint_setup_with_intent: (app_payload, fee_payment_method, intent_hashes, cancellable, authenticator_address, pub_key_x, pub_key_y)
      return [
        ...baseArgs,
        setupParams.authenticatorAddress,
        Array.from(setupParams.pubkeyX),
        Array.from(setupParams.pubkeyY),
      ]
    }

    // entrypoint_with_intent: (app_payload, fee_payment_method, intent_hashes, cancellable)
    return baseArgs
  }

  /**
   * Determine the entrypoint type based on conditions
   */
  private getEntrypointType(hasIntents: boolean, isSetup: boolean): EntrypointType {
    if (isSetup) {
      return hasIntents ? "entrypoint_setup_with_intent" : "entrypoint_setup"
    }
    return hasIntents ? "entrypoint_with_intent" : "entrypoint"
  }

  /**
   * Get the ABI for entrypoint or entrypoint_setup
   */
  private getEntrypointAbi(entrypointType: EntrypointType): FunctionAbi {
    const isSetup = entrypointType === "entrypoint_setup"
    const name = entrypointType
    console.log("getEntrypointAbi: ", name)

    const parameters = isSetup
      ? [
          APP_PAYLOAD_PARAM,
          FEE_PAYMENT_METHOD_PARAM,
          CANCELLABLE_PARAM,
          AUTHENTICATOR_ADDRESS_PARAM,
          PUB_KEY_X_PARAM,
          PUB_KEY_Y_PARAM,
        ]
      : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM]

    return {
      name,
      ...BASE_ABI_PROPS,
      parameters,
    } as unknown as FunctionAbi
  }

  /**
   * Get the ABI for entrypoint_with_intent or entrypoint_setup_with_intent
   */
  private getEntrypointWithIntentAbi(entrypointType: EntrypointType): FunctionAbi {
    const isSetup = entrypointType === "entrypoint_setup_with_intent"
    const name = entrypointType
    console.log("getEntrypointWithIntentAbi: ", name)

    const parameters = isSetup
      ? [
          APP_PAYLOAD_PARAM,
          FEE_PAYMENT_METHOD_PARAM,
          INTENT_HASHES_PARAM,
          CANCELLABLE_PARAM,
          AUTHENTICATOR_ADDRESS_PARAM,
          PUB_KEY_X_PARAM,
          PUB_KEY_Y_PARAM,
        ]
      : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, INTENT_HASHES_PARAM, CANCELLABLE_PARAM]

    return {
      name,
      ...BASE_ABI_PROPS,
      parameters,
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

const AUTHENTICATOR_ADDRESS_PARAM = {
  name: "authenticator_address",
  type: {
    kind: "struct",
    path: "aztec::protocol_types::address::AztecAddress",
    fields: [{ name: "inner", type: { kind: "field" } }],
  },
} as const

const PUB_KEY_X_PARAM = {
  name: "pub_key_x",
  type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
} as const

const PUB_KEY_Y_PARAM = {
  name: "pub_key_y",
  type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
} as const

const BASE_ABI_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}
