import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import {
  type EntrypointInterface,
  EntrypointPayload,
  type ExecutionRequestInit,
} from "@aztec/aztec.js/entrypoint"
import { HashedValues, TxExecutionRequest } from "@aztec/circuit-types"
import { type AztecAddress, Fr, GeneratorIndex, TxContext } from "@aztec/circuits.js"
import { type FunctionAbi, FunctionSelector, encodeArguments } from "@aztec/foundation/abi"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"

/** Default L1 chain ID to use when constructing txs (matches hardhat and anvil's default). */
export const DEFAULT_CHAIN_ID = 31337
/** Default protocol version to use. */
export const DEFAULT_VERSION = 1

export interface KernelAccountEntrypointInterface {
  /**
   * Generates an execution request out of set of function calls.
   * @param execution - The execution intents to be run.
   * @returns The authenticated transaction execution request.
   */
  createTxExecutionRequest(execution: ExecutionRequestInit): Promise<TxExecutionRequest>

  createTxExecutionRequestReturnPayloadHashes(
    exec: ExecutionRequestInit,
  ): Promise<{ txRequest: TxExecutionRequest; appPayloadHash: Fr; feePayloadHash: Fr }>
}

/**
 * Implementation for an entrypoint interface that follows the default entrypoint signature
 * for an account, which accepts an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */
export class KernelAccountEntrypoint implements KernelAccountEntrypointInterface {
  constructor(
    private address: AztecAddress,
    private auth: AuthWitnessProvider,
    private chainId: number = DEFAULT_CHAIN_ID,
    private version: number = DEFAULT_VERSION,
  ) {}

  async createTxExecutionRequest(exec: ExecutionRequestInit): Promise<TxExecutionRequest> {
    const { calls, fee, nonce, cancellable, authWitnesses } = exec
    const appPayload = await EntrypointPayload.fromAppExecution(calls, nonce)
    const feePayload = await EntrypointPayload.fromFeeOptions(this.address, fee)

    const abi = this.getEntrypointAbi()
    const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
    const intentHashes = [...rawIntentHashes, ...Array(4 - rawIntentHashes.length).fill(Fr.ZERO)]

    const entrypointHashedArgs = await HashedValues.fromValues(
      encodeArguments(abi, [appPayload, feePayload, intentHashes, !!cancellable]),
    )

    const combinedPayloadAuthWitness = await this.auth.createAuthWit(
      // @ts-ignore
      await computeCombinedPayloadHashWithAuthwit(appPayload, feePayload, intentHashes),
    )
    const txRequest = TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.address,
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext: new TxContext(this.chainId, this.version, fee.gasSettings),
      argsOfCalls: [
        ...appPayload.hashedArguments,
        ...feePayload.hashedArguments,
        entrypointHashedArgs,
      ],
      authWitnesses: [combinedPayloadAuthWitness],
    })

    return txRequest
  }

  async createTxExecutionRequestReturnPayloadHashes(
    exec: ExecutionRequestInit,
  ): Promise<{ txRequest: TxExecutionRequest; appPayloadHash: Fr; feePayloadHash: Fr }> {
    const { calls, fee, nonce, cancellable, authWitnesses } = exec
    const appPayload = await EntrypointPayload.fromAppExecution(calls, nonce)
    const feePayload = await EntrypointPayload.fromFeeOptions(this.address, fee)

    const abi = this.getEntrypointAbi()
    const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
    const intentHashes = [...rawIntentHashes, ...Array(4 - rawIntentHashes.length).fill(Fr.ZERO)]
    console.log(
      "intentHashes: ",
      intentHashes.map((h) => h.toString()),
    )
    const entrypointHashedArgs = await HashedValues.fromValues(
      encodeArguments(abi, [appPayload, feePayload, intentHashes, !!cancellable]),
    )

    const combinedPayloadAuthWitness = await this.auth.createAuthWit(
      // @ts-ignore
      await computeCombinedPayloadHashWithAuthwit(appPayload, feePayload, intentHashes),
    )
    console.log(
      "combinedPayloadAuthWitness requestHash: ",
      combinedPayloadAuthWitness.requestHash.toString(),
    )

    const txRequest = TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.address,
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext: new TxContext(this.chainId, this.version, fee.gasSettings),
      argsOfCalls: [
        ...appPayload.hashedArguments,
        ...feePayload.hashedArguments,
        entrypointHashedArgs,
      ],
      authWitnesses: [combinedPayloadAuthWitness],
    })

    return {
      txRequest,
      appPayloadHash: await appPayload.hash(),
      feePayloadHash: await feePayload.hash(),
    }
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
              { name: "nonce", type: { kind: "field" } },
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
              { name: "nonce", type: { kind: "field" } },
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

export async function computeCombinedPayloadHashWithAuthwit(
  appPayload: AppEntrypointPayload,
  feePayload: FeeEntrypointPayload,
  requestHashes: Fr[],
): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [await appPayload.hash(), await feePayload.hash(), ...requestHashes],
    GeneratorIndex.COMBINED_PAYLOAD,
  )
}

/** Entrypoint payload for app phase execution. */
class AppEntrypointPayload extends EntrypointPayload {
  override toFields(): Fr[] {
    return [...this.functionCallsToFields(), this.nonce]
  }
}

/** Entrypoint payload for fee payment to be run during setup phase. */
class FeeEntrypointPayload extends EntrypointPayload {
  #isFeePayer: boolean

  constructor(
    functionCalls: EncodedFunctionCall[],
    hashedArguments: HashedValues[],
    generatorIndex: number,
    nonce: Fr,
    isFeePayer: boolean,
  ) {
    super(functionCalls, hashedArguments, generatorIndex, nonce)
    this.#isFeePayer = isFeePayer
  }

  override toFields(): Fr[] {
    return [...this.functionCallsToFields(), this.nonce, new Fr(this.#isFeePayer)]
  }

  /* eslint-disable camelcase */
  /** Whether the sender should be appointed as fee payer. */
  get is_fee_payer() {
    return this.#isFeePayer
  }
  /* eslint-enable camelcase */
}

type EncodedFunctionCall = {
  /** Arguments hash for the call */
  args_hash: Fr
  /** Selector of the function to call */
  function_selector: Fr
  /** Address of the contract to call */
  target_address: Fr
  /** Whether the function is public or private */
  is_public: boolean
  /** Whether the function can alter state */
  is_static: boolean
}
