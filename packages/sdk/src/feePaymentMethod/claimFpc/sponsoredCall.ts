import { DomainSeparator } from "@aztec-labs/constants"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { type FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { Capsule, HashedValues } from "@aztec-labs/stdlib/tx"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { computeOuterAuthWitHash } from "@aztec-labs/stdlib/auth-witness"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import { CAPSULE_SLOT } from "../../utils/constants.js"

export const MAX_SPONSORED_CALLS = 5
export const INTENT_HASHES_LEN = 4
export const MAX_PUBLIC_CALLDATA_FIELDS = 16

export interface NoirFunctionCall {
  args_hash: Fr
  function_selector: FunctionSelector
  target_address: AztecAddress
  is_public: boolean
  hide_msg_sender: boolean
  is_static: boolean
}

export async function buildNoirFunctionCall(call: FunctionCall): Promise<{
  call: NoirFunctionCall
  hashedValues: HashedValues
  publicCalldata: Fr[]
  publicCalldataLen: number
}> {
  const isPublic = call.type === FunctionType.PUBLIC
  const calldata = isPublic ? [call.selector.toField(), ...call.args] : []
  if (calldata.length > MAX_PUBLIC_CALLDATA_FIELDS) {
    throw new Error(
      `ClaimFPC cannot sponsor a public call with ${calldata.length} calldata fields ` +
        `(${call.name}); the FPC binds the whole preimage, so ${MAX_PUBLIC_CALLDATA_FIELDS} is the limit`,
    )
  }
  const hashedValues = isPublic
    ? await HashedValues.fromCalldata(calldata)
    : await HashedValues.fromArgs(call.args)
  return {
    call: {
      args_hash: hashedValues.hash,
      function_selector: call.selector,
      target_address: call.to,
      is_public: isPublic,
      hide_msg_sender: call.hideMsgSender ?? false,
      is_static: call.isStatic ?? false,
    },
    hashedValues,
    publicCalldata: padCalldata(calldata),
    publicCalldataLen: calldata.length,
  }
}

function padCalldata(calldata: Fr[]): Fr[] {
  return [
    ...calldata,
    ...Array.from({ length: MAX_PUBLIC_CALLDATA_FIELDS - calldata.length }, () => Fr.ZERO),
  ]
}

export function emptyNoirFunctionCall(): NoirFunctionCall {
  return {
    args_hash: Fr.ZERO,
    function_selector: FunctionSelector.empty(),
    target_address: AztecAddress.ZERO,
    is_public: false,
    hide_msg_sender: false,
    is_static: false,
  }
}

export async function buildSponsoredCallBatch(calls: FunctionCall[]): Promise<{
  calls: NoirFunctionCall[]
  extraHashedArgs: HashedValues[]
  publicCalldata: Fr[][]
  publicCalldataLens: number[]
}> {
  if (calls.length === 0 || calls.length > MAX_SPONSORED_CALLS) {
    throw new Error(
      `sponsored batch must have 1..${MAX_SPONSORED_CALLS} calls, got ${calls.length}`,
    )
  }
  const built = await Promise.all(calls.map(buildNoirFunctionCall))
  const emptySlots = MAX_SPONSORED_CALLS - built.length
  return {
    calls: [
      ...built.map((b) => b.call),
      ...Array.from({ length: emptySlots }, emptyNoirFunctionCall),
    ],
    extraHashedArgs: built.map((b) => b.hashedValues),
    publicCalldata: [
      ...built.map((b) => b.publicCalldata),
      ...Array.from({ length: emptySlots }, () => padCalldata([])),
    ],
    publicCalldataLens: [...built.map((b) => b.publicCalldataLen), ...Array(emptySlots).fill(0)],
  }
}

export function padIntentHashes(intentHashes: Fr[]): Fr[] {
  if (intentHashes.length > INTENT_HASHES_LEN) {
    throw new Error(
      `at most ${INTENT_HASHES_LEN} intents per sponsored tx, got ${intentHashes.length}`,
    )
  }
  return [
    ...intentHashes,
    ...Array.from({ length: INTENT_HASHES_LEN - intentHashes.length }, () => Fr.ZERO),
  ]
}

export async function computeIntentsOnlySignatureHash(intentHashes: Fr[]): Promise<Fr> {
  return poseidon2HashWithSeparator(
    padIntentHashes(intentHashes),
    DomainSeparator.SIGNATURE_PAYLOAD,
  )
}

export async function computeIntentsOnlyAuthWitHash(
  account: AztecAddress,
  chainInfo: ChainInfo,
  intentHashes: Fr[],
): Promise<Fr> {
  return computeOuterAuthWitHash(
    account,
    chainInfo.chainId,
    chainInfo.version,
    await computeIntentsOnlySignatureHash(intentHashes),
  )
}

export function buildIntentCapsule(account: AztecAddress, intentHashes: Fr[]): Capsule {
  return new Capsule(account, new Fr(CAPSULE_SLOT), [Fr.ZERO, ...padIntentHashes(intentHashes)])
}
