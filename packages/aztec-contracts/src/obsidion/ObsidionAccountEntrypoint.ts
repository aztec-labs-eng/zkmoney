import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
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
import { encodeArguments, FunctionAbi, FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"

/** Default L1 chain ID to use when constructing txs (matches hardhat and anvil's default). */
export const DEFAULT_CHAIN_ID = 31337
/** Default protocol version to use. */
export const DEFAULT_VERSION = 1
/**
 * Implementation for an entrypoint interface that follows the default entrypoint signature
 * for an account, which accepts an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */
export class ObsidionAccountEntrypoint implements EntrypointInterface {
  private isPubliclyDeployed: boolean = false

  constructor(
    private address: AztecAddress,
    private auth: AuthWitnessProvider,
    private chainId: number = DEFAULT_CHAIN_ID,
    private version: number = DEFAULT_VERSION,
    private deployPayloadPromise?: Promise<ExecutionPayload>,
  ) {}

  async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    // Initial request with calls, authWitnesses and capsules
    const { calls, authWitnesses, capsules, extraHashedArgs } = exec

    // lazy-construct the public deploy payload if defined
    if (this.deployPayloadPromise && this.isAccountOperation(calls) && !this.isPubliclyDeployed) {
      const payload = await this.deployPayloadPromise

      calls.unshift(...payload.calls)
      capsules.unshift(...payload.capsules)
      extraHashedArgs.unshift(...payload.extraHashedArgs)
      authWitnesses.unshift(...payload.authWitnesses)

      this.isPubliclyDeployed = true
    }
    console.log(
      "[ObsidionAccountEntrypoint] calls: ",
      calls.map((c) => c.name),
    )

    // Global tx options
    const { cancellable, txNonce, feePaymentMethodOptions } = options
    // console.log("cancellable: ", cancellable)
    // console.log("txNonce: ", txNonce)
    // console.log("feePaymentMethodOptions: ", feePaymentMethodOptions)

    // Encode the calls for the app
    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)

    // Obtain the entrypoint hashed args, built from the app and fee encoded calls
    const appEncodedCallsHash = await appEncodedCalls.hash()

    const isEntrypointWithIntent = authWitnesses.length > 0

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    console.log("isEntrypointWithIntent: ", isEntrypointWithIntent)
    if (isEntrypointWithIntent) {
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      const intentHashes = [...rawIntentHashes, ...Array(4 - rawIntentHashes.length).fill(Fr.ZERO)]

      abi = this.getEntrypointWithIntentAbi()
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [
          appEncodedCalls,
          feePaymentMethodOptions,
          intentHashes,
          !!cancellable,
        ]),
      )

      capsules.push(
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [
          appEncodedCallsHash,
          ...intentHashes,
          ...Array(4 - intentHashes.length).fill(Fr.ONE),
        ]),
      )

      // console.log("capsules: ", capsules.length)

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi()
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [appEncodedCalls, feePaymentMethodOptions, !!cancellable]),
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
    }

    const combinedPayloadAuthWitness = await this.auth.createAuthWit(payloadHash)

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

  private accountOps: string[] = ["rotate", "install", "uninstall", "reinstall"]

  private isAccountOperation(calls: FunctionCall[]) {
    return calls.some((c) => this.accountOps.includes(c.name) && c.to.equals(this.address))
  }

  private getEntrypointAbi() {
    return {
      name: "entrypoint",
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
  private getEntrypointWithIntentAbi() {
    return {
      name: "entrypoint_with_intent",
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
        { name: "intent_hashes", type: { kind: "array", length: 4, type: { kind: "field" } } },
        { name: "cancellable", type: { kind: "boolean" } },
      ],
      returnTypes: [],
      errorTypes: {},
    } as FunctionAbi
  }
}
