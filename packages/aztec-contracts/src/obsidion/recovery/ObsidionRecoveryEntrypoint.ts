import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { Capsule, HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { Fr } from "@aztec/foundation/fields"
import { encodeArguments, FunctionAbi, FunctionSelector } from "@aztec/stdlib/abi"

/**
 * Builds TxExecutionRequests that target the account’s recovery entrypoints:
 * - entrypoint_propose_recovery
 * - entrypoint_execute_recovery
 *
 * Important differences vs ObsidionAccountEntrypoint:
 * - Uses RecoveryPayload (same shape as AppPayload) but different entrypoint function names.
 * - Does NOT append a “combined payload” signature witness.
 * - Caller must supply recovery-method authWitnesses + capsules (and any extra hashed args).
 */
export class ObsidionRecoveryEntrypoint {
  constructor(private address: AztecAddress, private chainId: number, private version: number) {}

  async createProposeRecoveryTxExecutionRequest(
    appEncodedCalls: EncodedAppEntrypointCalls,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
    recoveryAuthWitnesses: AuthWitness[],
    capsules: Capsule[] = [],
    extraHashedArgs: HashedValues[] = [],
  ): Promise<TxExecutionRequest> {
    return await this.createRecoveryTxExecutionRequest(
      "entrypoint_propose_recovery",
      appEncodedCalls,
      gasSettings,
      options,
      recoveryAuthWitnesses,
      capsules,
      extraHashedArgs,
    )
  }

  async createExecuteRecoveryTxExecutionRequest(
    appEncodedCalls: EncodedAppEntrypointCalls,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
    recoveryAuthWitnesses: AuthWitness[],
    capsules: Capsule[] = [],
    extraHashedArgs: HashedValues[] = [],
  ): Promise<TxExecutionRequest> {
    return await this.createRecoveryTxExecutionRequest(
      "entrypoint_execute_recovery",
      appEncodedCalls,
      gasSettings,
      options,
      recoveryAuthWitnesses,
      capsules,
      extraHashedArgs,
    )
  }

  private async createRecoveryTxExecutionRequest(
    entrypointName: "entrypoint_propose_recovery" | "entrypoint_execute_recovery",
    appEncodedCalls: EncodedAppEntrypointCalls,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
    recoveryAuthWitnesses: AuthWitness[],
    capsules: Capsule[],
    extraHashedArgs: HashedValues[],
  ): Promise<TxExecutionRequest> {
    const { cancellable, feePaymentMethodOptions } = options

    const abi = getRecoveryEntrypointAbi(entrypointName)
    const entrypointHashedArgs = await HashedValues.fromArgs(
      encodeArguments(abi, [appEncodedCalls, feePaymentMethodOptions, !!cancellable]),
    )

    return TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.address,
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext: new TxContext(this.chainId, this.version, gasSettings),
      argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
      authWitnesses: [...recoveryAuthWitnesses],
      capsules,
      salt: Fr.random(),
    })
  }
}

// Shared ABI types copied from ObsidionAccountEntrypoint but renamed “recovery_payload”.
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

const RECOVERY_PAYLOAD_PARAM = {
  name: "recovery_payload",
  type: {
    kind: "struct",
    // Path does not need to be exact; encoding is driven by fields/kinds.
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

function getRecoveryEntrypointAbi(
  name: "entrypoint_propose_recovery" | "entrypoint_execute_recovery",
): FunctionAbi {
  return {
    name,
    ...BASE_ABI_PROPS,
    parameters: [RECOVERY_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM],
  } as unknown as FunctionAbi
}
