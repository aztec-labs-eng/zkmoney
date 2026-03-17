import { Fr, Fq } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionCall, FunctionSelector, encodeArguments, type FunctionAbi } from "@aztec/stdlib/abi"
import { deriveKeys, deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { computePartialAddress } from "@aztec/stdlib/contract"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"

/**
 * Build a `recover_account` function call that proves master secret key
 * knowledge and enables a new passkey on the alpha account contract.
 *
 * Only the outgoing-viewing and tagging SECRET keys enter the circuit
 * (less sensitive). The nullifier and incoming-viewing keys are passed
 * as public-key hints only.
 */
export async function buildRecoverAccountCall(
  accountAddress: AztecAddress,
  secretKey: Fr,
  contractInstance: ContractInstanceWithAddress,
  newPubKeyX: Uint8Array,
  newPubKeyY: Uint8Array,
): Promise<FunctionCall> {
  const keys = await deriveKeys(secretKey)

  // Secret keys we expose to the circuit (less sensitive)
  const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
  const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])

  // Public keys we pass as hints (sensitive — never revealed as secrets)
  const npk = keys.publicKeys.masterNullifierPublicKey
  const ivpk = keys.publicKeys.masterIncomingViewingPublicKey

  const partialAddress = await computePartialAddress(contractInstance)

  const abi = RECOVER_ACCOUNT_ABI as unknown as FunctionAbi
  const args = [
    ovsk.hi,
    ovsk.lo,
    tsk.hi,
    tsk.lo,
    npk.x,
    npk.y,
    ivpk.x,
    ivpk.y,
    partialAddress,
    Array.from(newPubKeyX),
    Array.from(newPubKeyY),
  ]

  const encodedArgs = encodeArguments(abi, args)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)

  return FunctionCall.from({
    name: abi.name,
    to: accountAddress,
    selector,
    type: abi.functionType,
    hideMsgSender: false,
    isStatic: false,
    args: encodedArgs,
    returnTypes: [],
  })
}

const FIELD_PARAM = { kind: "field" } as const

const BYTE_ARRAY_32_PARAM = {
  kind: "array",
  length: 32,
  type: { kind: "integer", sign: "unsigned", width: 8 },
} as const

const RECOVER_ACCOUNT_ABI = {
  name: "recover_account",
  functionType: "private",
  isInitializer: false,
  isInternal: false,
  isStatic: false,
  isOnlySelf: false,
  parameters: [
    { name: "ovsk_m_hi", type: FIELD_PARAM },
    { name: "ovsk_m_lo", type: FIELD_PARAM },
    { name: "tsk_m_hi", type: FIELD_PARAM },
    { name: "tsk_m_lo", type: FIELD_PARAM },
    { name: "npk_m_x", type: FIELD_PARAM },
    { name: "npk_m_y", type: FIELD_PARAM },
    { name: "ivpk_m_x", type: FIELD_PARAM },
    { name: "ivpk_m_y", type: FIELD_PARAM },
    { name: "partial_address", type: FIELD_PARAM },
    { name: "new_pub_key_x", type: BYTE_ARRAY_32_PARAM },
    { name: "new_pub_key_y", type: BYTE_ARRAY_32_PARAM },
  ],
  returnTypes: [],
  errorTypes: {},
} as const
