import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import {
  Capsule,
  ExecutionPayload,
  HashedValues,
  TxContext,
  TxExecutionRequest,
} from "@aztec/stdlib/tx"
import { GeneratorIndex } from "@aztec/constants"
import { EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { CAPSULE_SLOT } from "../utils/constants.js"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { encodeArguments, FunctionAbi, FunctionSelector } from "@aztec/stdlib/abi"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"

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
    options: ObsidionEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    console.log("[Entrypoint] ═══════════════════════════════════════════")
    console.log("[Entrypoint] createTxExecutionRequest starting...")
    console.log("[Entrypoint] gasSettings:", gasSettings?.toString?.() ?? "NO_TOSTRING")
    console.log("[Entrypoint] gasSettings type:", typeof gasSettings)

    // Debug gasSettings in detail
    if (gasSettings) {
      console.log("[Entrypoint] gasSettings.gasLimits:", JSON.stringify(gasSettings.gasLimits))
      console.log(
        "[Entrypoint] gasSettings.teardownGasLimits:",
        JSON.stringify(gasSettings.teardownGasLimits),
      )
      console.log(
        "[Entrypoint] gasSettings.maxFeesPerGas:",
        gasSettings.maxFeesPerGas?.toString?.() ?? "NO_TOSTRING",
      )
      if (gasSettings.maxFeesPerGas) {
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerDaGas:",
          gasSettings.maxFeesPerGas.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerDaGas type:",
          typeof gasSettings.maxFeesPerGas.feePerDaGas,
        )
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerDaGas === undefined:",
          gasSettings.maxFeesPerGas.feePerDaGas === undefined,
        )
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerL2Gas:",
          gasSettings.maxFeesPerGas.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerL2Gas type:",
          typeof gasSettings.maxFeesPerGas.feePerL2Gas,
        )
        console.log(
          "[Entrypoint] gasSettings.maxFeesPerGas.feePerL2Gas === undefined:",
          gasSettings.maxFeesPerGas.feePerL2Gas === undefined,
        )
      }
      console.log(
        "[Entrypoint] gasSettings.maxPriorityFeesPerGas:",
        gasSettings.maxPriorityFeesPerGas?.toString?.() ?? "NO_TOSTRING",
      )
      if (gasSettings.maxPriorityFeesPerGas) {
        console.log(
          "[Entrypoint] gasSettings.maxPriorityFeesPerGas.feePerDaGas:",
          gasSettings.maxPriorityFeesPerGas.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[Entrypoint] gasSettings.maxPriorityFeesPerGas.feePerDaGas type:",
          typeof gasSettings.maxPriorityFeesPerGas.feePerDaGas,
        )
        console.log(
          "[Entrypoint] gasSettings.maxPriorityFeesPerGas.feePerL2Gas:",
          gasSettings.maxPriorityFeesPerGas.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[Entrypoint] gasSettings.maxPriorityFeesPerGas.feePerL2Gas type:",
          typeof gasSettings.maxPriorityFeesPerGas.feePerL2Gas,
        )
      }
    }

    const { isSetup, setupParams } = options
    console.log("[Entrypoint] isSetup:", isSetup)
    console.log("[Entrypoint] setupParams:", !!setupParams)

    // Initial request with calls, authWitnesses and capsules
    const { calls, authWitnesses, capsules, extraHashedArgs } = exec

    console.log(
      "[Entrypoint] exec.calls: ",
      calls.map((c) => c.name),
    )
    console.log("[Entrypoint] authWitnesses.length:", authWitnesses.length)
    console.log("[Entrypoint] capsules.length:", capsules.length)
    console.log("[Entrypoint] extraHashedArgs.length:", extraHashedArgs.length)

    // Global tx options
    const { cancellable, txNonce, feePaymentMethodOptions } = options
    console.log("[Entrypoint] cancellable:", cancellable)
    console.log("[Entrypoint] txNonce:", txNonce?.toString?.() ?? "undefined")
    console.log("[Entrypoint] feePaymentMethodOptions:", feePaymentMethodOptions)

    // Encode the calls for the app
    console.log("[Entrypoint] Creating EncodedAppEntrypointCalls...")
    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)
    console.log("[Entrypoint] EncodedAppEntrypointCalls created")

    // Obtain the entrypoint hashed args, built from the app and fee encoded calls
    console.log("[Entrypoint] Getting appEncodedCallsHash...")
    const appEncodedCallsHash = await appEncodedCalls.hash()
    console.log("[Entrypoint] appEncodedCallsHash:", appEncodedCallsHash.toString())

    // Determine entrypoint type based on conditions
    const hasIntents = authWitnesses.length > 0
    const entrypointType = this.getEntrypointType(hasIntents, isSetup)
    console.log("[Entrypoint] hasIntents:", hasIntents)
    console.log("[Entrypoint] entrypointType:", entrypointType)

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    if (hasIntents) {
      console.log("[Entrypoint] Processing with intents...")
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      console.log("[Entrypoint] rawIntentHashes.length:", rawIntentHashes.length)
      const intentHashes = [
        ...rawIntentHashes,
        ...Array(INTENT_HASHES_LEN - rawIntentHashes.length).fill(Fr.ZERO),
      ]
      console.log("[Entrypoint] intentHashes prepared, length:", intentHashes.length)

      abi = this.getEntrypointWithIntentAbi(entrypointType)
      console.log("[Entrypoint] Got ABI for:", abi.name)

      const abiArgs = this.buildArgsWithIntent(
        appEncodedCalls,
        feePaymentMethodOptions,
        intentHashes,
        !!cancellable,
        isSetup,
        setupParams,
      )
      console.log("[Entrypoint] abiArgs built, length:", abiArgs.length)

      console.log("[Entrypoint] Encoding arguments...")
      try {
        const encodedArgs = encodeArguments(abi, abiArgs)
        console.log("[Entrypoint] Arguments encoded successfully")
        entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)
        console.log("[Entrypoint] HashedValues created")
      } catch (encodeError: any) {
        console.error("[Entrypoint] ERROR encoding arguments:", encodeError?.message ?? encodeError)
        console.error("[Entrypoint] ERROR stack:", encodeError?.stack)
        throw encodeError
      }

      // Capsule format: [app_hash, intent0, intent1, intent2, intent3]
      capsules.push(
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [appEncodedCallsHash, ...intentHashes]),
      )
      console.log("[Entrypoint] Capsule pushed")

      // Payload hash binds the tx app call hash and the intent hashes into one signature challenge.
      console.log("[Entrypoint] Computing combined payload hash...")
      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
      console.log("[Entrypoint] payloadHash:", payloadHash.toString())
    } else {
      console.log("[Entrypoint] Processing without intents...")
      abi = this.getEntrypointAbi(entrypointType)
      console.log("[Entrypoint] Got ABI for:", abi.name)

      const abiArgs = this.buildArgs(
        appEncodedCalls,
        feePaymentMethodOptions,
        !!cancellable,
        isSetup,
        setupParams,
      )
      console.log("[Entrypoint] abiArgs built, length:", abiArgs.length)

      console.log("[Entrypoint] Encoding arguments...")
      try {
        const encodedArgs = encodeArguments(abi, abiArgs)
        console.log("[Entrypoint] Arguments encoded successfully")
        entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)
        console.log("[Entrypoint] HashedValues created")
      } catch (encodeError: any) {
        console.error("[Entrypoint] ERROR encoding arguments:", encodeError?.message ?? encodeError)
        console.error("[Entrypoint] ERROR stack:", encodeError?.stack)
        throw encodeError
      }

      payloadHash = appEncodedCallsHash
      console.log("[Entrypoint] payloadHash (from appEncodedCallsHash):", payloadHash.toString())
    }

    console.log("[Entrypoint] Creating auth witness for payloadHash...")
    const combinedPayloadAuthWitness = await this.authenticator.createAuthWit(payloadHash)

    console.log(
      "[Entrypoint] combinedPayloadAuthWitness requestHash: ",
      combinedPayloadAuthWitness.requestHash.toString(),
    )
    console.log(
      "[Entrypoint] combinedPayloadAuthWitness witness length:",
      combinedPayloadAuthWitness.witness.length,
    )

    // Assemble the tx request
    console.log("[Entrypoint] Assembling TxExecutionRequest...")
    console.log("[Entrypoint] entrypointHashedArgs.hash:", entrypointHashedArgs.hash.toString())
    console.log("[Entrypoint] origin:", this.address.toString())
    console.log("[Entrypoint] chainId:", this.chainId)
    console.log("[Entrypoint] version:", this.version)

    console.log("[Entrypoint] Creating TxContext with gasSettings...")
    try {
      const txContext = new TxContext(this.chainId, this.version, gasSettings)
      console.log("[Entrypoint] TxContext created successfully")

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

      console.log("[Entrypoint] TxExecutionRequest created successfully")
      console.log("[Entrypoint] ═══════════════════════════════════════════")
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
