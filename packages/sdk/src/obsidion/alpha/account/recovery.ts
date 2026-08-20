import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
  type FunctionAbi,
} from "@aztec/stdlib/abi"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"

/**
 * Build a self-service recovery `TxExecutionRequest` for an initialized account.
 *
 * The entrypoint proves master secret key knowledge (via ovsk/tsk derivation)
 * and enables a new passkey. npk_m, ivpk_m, and partial_address are fetched
 * from the PXE oracle — no need to pass them.
 *
 * @param isSetup - If true, uses `recover_account_setup` (initializes the account).
 *   Use this when the account was never initialized (no prior transactions).
 */
export async function buildRecoveryTxRequest(
  accountAddress: AztecAddress,
  secretKey: Fr,
  newPubKeyX: Uint8Array,
  newPubKeyY: Uint8Array,
  gasSettings: GasSettings,
  chainId: number,
  version: number,
  feePaymentMethodOptions: number = 0,
  feeSetupCall?: FunctionCall,
  isSetup: boolean = false,
): Promise<TxExecutionRequest> {
  // Derive secret keys from master secret (less sensitive — exposed to circuit)
  const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
  const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])

  return buildRecoveryTxRequestFromSecrets(
    accountAddress,
    ovsk.hi,
    ovsk.lo,
    tsk.hi,
    tsk.lo,
    newPubKeyX,
    newPubKeyY,
    gasSettings,
    chainId,
    version,
    feePaymentMethodOptions,
    feeSetupCall,
    isSetup,
  )
}

/**
 * Build a self-service recovery `TxExecutionRequest` from raw secret key scalars.
 *
 * Use this when you already have derived ovsk/tsk (e.g., for testing with
 * intentionally wrong parameters).
 */
export async function buildRecoveryTxRequestFromSecrets(
  accountAddress: AztecAddress,
  ovskHi: Fr,
  ovskLo: Fr,
  tskHi: Fr,
  tskLo: Fr,
  newPubKeyX: Uint8Array,
  newPubKeyY: Uint8Array,
  gasSettings: GasSettings,
  chainId: number,
  version: number,
  feePaymentMethodOptions: number = 0,
  feeSetupCall?: FunctionCall,
  isSetup: boolean = false,
): Promise<TxExecutionRequest> {
  // Encode the fee call struct
  let encodedFeeCall: EncodedFeeCall
  const extraHashedArgs: HashedValues[] = []

  if (feeSetupCall) {
    const feeCallArgsHashed = await HashedValues.fromArgs(feeSetupCall.args)
    extraHashedArgs.push(feeCallArgsHashed)
    encodedFeeCall = {
      args_hash: feeCallArgsHashed.hash,
      function_selector: feeSetupCall.selector,
      target_address: feeSetupCall.to,
      is_public: feeSetupCall.type === "public",
      hide_msg_sender: feeSetupCall.hideMsgSender,
      is_static: feeSetupCall.isStatic,
    }
  } else {
    encodedFeeCall = EMPTY_ENCODED_CALL
  }

  const abi = isSetup
    ? (RECOVER_ACCOUNT_SETUP_ABI as unknown as FunctionAbi)
    : (RECOVER_ACCOUNT_ABI as unknown as FunctionAbi)

  const args = [
    feePaymentMethodOptions,
    encodedFeeCall,
    ovskHi,
    ovskLo,
    tskHi,
    tskLo,
    Array.from(newPubKeyX),
    Array.from(newPubKeyY),
  ]

  const encodedArgs = encodeArguments(abi, args)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)

  const txContext = new TxContext(chainId, version, gasSettings)

  return TxExecutionRequest.from({
    origin: accountAddress,
    functionSelector: selector,
    firstCallArgsHash: entrypointHashedArgs.hash,
    txContext,
    argsOfCalls: [...extraHashedArgs, entrypointHashedArgs],
    authWitnesses: [],
    capsules: [],
    salt: Fr.random(),
  })
}

/**
 * The recovery entrypoint as a ClaimFPC-sponsored inner call: same MSK proof and key enable,
 * fee handled by the sponsoring FPC (`fee_method` 0 with an empty call is a no-op inside
 * `handle_recovery_fee`). Whitelist-matched ByClass, so the batch carries the account's class
 * witness beside it.
 */
export async function buildRecoverAccountCall(
  accountAddress: AztecAddress,
  secretKey: Fr,
  newPubKeyX: Uint8Array,
  newPubKeyY: Uint8Array,
  isSetup: boolean = false,
): Promise<FunctionCall> {
  const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
  const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
  const abi = (isSetup ? RECOVER_ACCOUNT_SETUP_ABI : RECOVER_ACCOUNT_ABI) as unknown as FunctionAbi
  const args = encodeArguments(abi, [
    0, // EXTERNAL: the sponsoring FPC already set itself fee payer before this call runs
    EMPTY_ENCODED_CALL,
    ovsk.hi,
    ovsk.lo,
    tsk.hi,
    tsk.lo,
    Array.from(newPubKeyX),
    Array.from(newPubKeyY),
  ])
  return FunctionCall.from({
    name: abi.name,
    to: accountAddress,
    selector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args,
    returnTypes: [],
  })
}

// ============================================================================
// ABI types
// ============================================================================

interface EncodedFeeCall {
  args_hash: Fr
  function_selector: FunctionSelector
  target_address: AztecAddress
  is_public: boolean
  hide_msg_sender: boolean
  is_static: boolean
}

const EMPTY_ENCODED_CALL: EncodedFeeCall = {
  args_hash: Fr.ZERO,
  function_selector: FunctionSelector.fromField(new Fr(0)),
  target_address: AztecAddress.ZERO,
  is_public: false,
  hide_msg_sender: false,
  is_static: false,
}

const FIELD_PARAM = { kind: "field" } as const

const FEE_METHOD_PARAM = {
  kind: "integer",
  sign: "unsigned",
  width: 8,
} as const

const BYTE_ARRAY_32_PARAM = {
  kind: "array",
  length: 32,
  type: { kind: "integer", sign: "unsigned", width: 8 },
} as const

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

const RECOVERY_PARAMS = [
  { name: "fee_method", type: FEE_METHOD_PARAM },
  { name: "fee_call", type: FUNCTION_CALL_TYPE },
  { name: "ovsk_m_hi", type: FIELD_PARAM },
  { name: "ovsk_m_lo", type: FIELD_PARAM },
  { name: "tsk_m_hi", type: FIELD_PARAM },
  { name: "tsk_m_lo", type: FIELD_PARAM },
  { name: "new_pub_key_x", type: BYTE_ARRAY_32_PARAM },
  { name: "new_pub_key_y", type: BYTE_ARRAY_32_PARAM },
] as const

const BASE_ABI_PROPS = {
  functionType: "private" as const,
  isInitializer: false,
  isInternal: false,
  isStatic: false,
  isOnlySelf: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

const RECOVER_ACCOUNT_ABI = {
  name: "recover_account",
  ...BASE_ABI_PROPS,
  parameters: RECOVERY_PARAMS,
} as const

const RECOVER_ACCOUNT_SETUP_ABI = {
  name: "recover_account_setup",
  ...BASE_ABI_PROPS,
  parameters: RECOVERY_PARAMS,
} as const
