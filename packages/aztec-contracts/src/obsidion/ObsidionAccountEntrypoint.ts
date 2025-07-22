import {
  AztecAddress,
  encodeArguments,
  FunctionAbi,
  FunctionSelector,
  HashedValues,
  Fr,
  TxExecutionRequest,
  FunctionCall,
} from "@aztec/aztec.js"
import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import { EncodedCallsForEntrypoint } from "@aztec/entrypoints/encoding"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { Capsule, TxContext } from "@aztec/stdlib/tx"
import { GeneratorIndex } from "@aztec/constants"
import { EntrypointInterface, FeeOptions, TxExecutionOptions } from "@aztec/entrypoints/interfaces"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { CAPSULE_SLOT } from "../utils/constants.js"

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
    fee: FeeOptions,
    options: TxExecutionOptions,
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
    const { cancellable, txNonce } = options
    // Encode the calls for the app
    const appEncodedCalls = await EncodedCallsForEntrypoint.fromAppExecution(calls, txNonce)
    // Get the execution payload for the fee, it includes the calls and potentially authWitnesses
    const { calls: feeCalls, authWitnesses: feeAuthwitnesses } =
      await fee.paymentMethod.getExecutionPayload(fee.gasSettings)
    // Encode the calls for the fee
    const feePayer = await fee.paymentMethod.getFeePayer(fee.gasSettings)
    const isFeePayer = feePayer.equals(this.address)
    const feeEncodedCalls = await EncodedCallsForEntrypoint.fromFeeCalls(feeCalls, isFeePayer)

    // Obtain the entrypoint hashed args, built from the app and fee encoded calls
    const appEncodedCallsHash = await appEncodedCalls.hash()
    const feeEncodedCallsHash = await feeEncodedCalls.hash()

    const isEntrypointWithIntent = authWitnesses.length > 0

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    if (isEntrypointWithIntent) {
      const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
      const intentHashes = [...rawIntentHashes, ...Array(4 - rawIntentHashes.length).fill(Fr.ZERO)]

      abi = this.getEntrypointWithIntentAbi()
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [appEncodedCalls, feeEncodedCalls, intentHashes, !!cancellable]),
      )

      capsules.push(
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [
          appEncodedCallsHash,
          feeEncodedCallsHash,
          ...intentHashes,
          ...Array(4 - intentHashes.length).fill(Fr.ONE),
        ]),
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, feeEncodedCallsHash, ...intentHashes],
        GeneratorIndex.COMBINED_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi()
      entrypointHashedArgs = await HashedValues.fromArgs(
        encodeArguments(abi, [appEncodedCalls, feeEncodedCalls, !!cancellable]),
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, feeEncodedCallsHash],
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
      txContext: new TxContext(this.chainId, this.version, fee.gasSettings),
      argsOfCalls: [
        ...appEncodedCalls.hashedArguments,
        ...feeEncodedCalls.hashedArguments,
        entrypointHashedArgs,
        ...extraHashedArgs,
      ],
      authWitnesses: [...authWitnesses, ...feeAuthwitnesses, combinedPayloadAuthWitness],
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
                  length: 4,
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
        {
          name: "fee_payload",
          type: {
            kind: "struct",
            path: "authwit::entrypoint::fee::FeePayload",
            fields: [
              {
                name: "function_calls",
                type: {
                  kind: "array",
                  length: 2,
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
                      { name: "is_static", type: { kind: "boolean" } },
                    ],
                  },
                },
              },
              { name: "tx_nonce", type: { kind: "field" } },
              { name: "is_fee_payer", type: { kind: "boolean" } },
            ],
          },
          visibility: "public",
        },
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
                  length: 4,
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
        {
          name: "fee_payload",
          type: {
            kind: "struct",
            path: "authwit::entrypoint::fee::FeePayload",
            fields: [
              {
                name: "function_calls",
                type: {
                  kind: "array",
                  length: 2,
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
                      { name: "is_static", type: { kind: "boolean" } },
                    ],
                  },
                },
              },
              { name: "tx_nonce", type: { kind: "field" } },
              { name: "is_fee_payer", type: { kind: "boolean" } },
            ],
          },
          visibility: "public",
        },
        { name: "intent_hashes", type: { kind: "array", length: 4, type: { kind: "field" } } },
        { name: "cancellable", type: { kind: "boolean" } },
      ],
      returnTypes: [],
      errorTypes: {},
    } as FunctionAbi
  }
}
