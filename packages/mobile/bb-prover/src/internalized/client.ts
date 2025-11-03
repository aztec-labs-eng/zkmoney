/**
 * Internalized version of @aztec/noir-protocol-circuits-types/src/execution/client.ts
 * Modified to use async abiEncode/abiDecode from noirc_abi_rn
 */

import { MEGA_VK_LENGTH_IN_FIELDS } from "@aztec/constants"
import { pushTestData } from "@aztec/foundation/testing"
import type { WitnessMap } from "@aztec/noir-acvm_js"
import { abiDecode, abiDecodeBinary, abiEncode } from "@aztec/noir-noirc_abi"
import type { Abi, InputMap } from "@aztec/noir-types"
import type {
  HidingKernelToPublicPrivateInputs,
  HidingKernelToRollupPrivateInputs,
  PrivateKernelCircuitPublicInputs,
  PrivateKernelInitCircuitPrivateInputs,
  PrivateKernelInnerCircuitPrivateInputs,
  PrivateKernelResetCircuitPrivateInputsVariants,
  PrivateKernelTailCircuitPrivateInputs,
  PrivateKernelTailCircuitPublicInputs,
} from "@aztec/stdlib/kernel"

// Import conversion functions directly from the conversion modules
// These are not all exported through the main client entrypoint
import {
  mapPaddedSideEffectAmountsToNoir,
  mapPaddedSideEffectsToNoir,
  mapPrivateCallDataToNoir,
  mapPrivateCircuitPublicInputsToNoir,
  mapPrivateKernelCircuitPublicInputsFromNoir,
  mapPrivateKernelCircuitPublicInputsToNoir,
  mapPrivateKernelDataToNoir,
  mapPrivateKernelResetHintsToNoir,
  mapPrivateKernelTailCircuitPublicInputsForPublicFromNoir,
  mapPrivateKernelTailCircuitPublicInputsForRollupFromNoir,
  mapTxRequestToNoir,
} from "./conversion/client.js"
import {
  mapFieldToNoir,
  mapPrivateToPublicKernelCircuitPublicInputsToNoir,
  mapPrivateToRollupKernelCircuitPublicInputsToNoir,
  mapU64ToNoir,
  mapVkDataToNoir,
} from "./conversion/common.js"
import type {
  HidingKernelToPublicInputType,
  HidingKernelToRollupInputType,
  PrivateKernelInitInputType,
  PrivateKernelInitReturnType,
  PrivateKernelInnerInputType,
  PrivateKernelInnerReturnType,
  PrivateKernelResetReturnType,
  PrivateKernelTailInputType,
  PrivateKernelTailReturnType,
  PrivateKernelTailToPublicInputType,
  PrivateKernelTailToPublicReturnType,
} from "@aztec/noir-protocol-circuits-types/types"

// DecodedInputs type definition (not exported from main package)
type DecodedInputs = {
  return_value: any
  inputs: Record<string, any>
}

/* eslint-disable camelcase */

/**
 * Converts the inputs of the private kernel init circuit into a witness map
 * @param inputs - The private kernel inputs.
 * @returns The witness map
 */
export async function convertPrivateKernelInitInputsToWitnessMapWithAbi(
  privateKernelInitCircuitPrivateInputs: PrivateKernelInitCircuitPrivateInputs,
  privateKernelInitAbi: Abi,
): Promise<WitnessMap> {
  const mapped: PrivateKernelInitInputType = {
    tx_request: mapTxRequestToNoir(privateKernelInitCircuitPrivateInputs.txRequest),
    vk_tree_root: mapFieldToNoir(privateKernelInitCircuitPrivateInputs.vkTreeRoot),
    protocol_contract_tree_root: mapFieldToNoir(
      privateKernelInitCircuitPrivateInputs.protocolContractTreeRoot,
    ),
    private_call: mapPrivateCallDataToNoir(privateKernelInitCircuitPrivateInputs.privateCall),
    is_private_only: privateKernelInitCircuitPrivateInputs.isPrivateOnly,
    first_nullifier_hint: mapFieldToNoir(privateKernelInitCircuitPrivateInputs.firstNullifierHint),
    app_public_inputs: mapPrivateCircuitPublicInputsToNoir(
      privateKernelInitCircuitPrivateInputs.privateCall.publicInputs,
    ),
  }
  pushTestData("private-kernel-init", mapped)
  const initialWitnessMap = await abiEncode(privateKernelInitAbi, mapped)
  return initialWitnessMap
}

/**
 * Converts the inputs of the private kernel inner circuit into a witness map
 * @param inputs - The private kernel inputs.
 * @returns The witness map
 */
export async function convertPrivateKernelInnerInputsToWitnessMapWithAbi(
  privateKernelInnerCircuitPrivateInputs: PrivateKernelInnerCircuitPrivateInputs,
  privateKernelInnerAbi: Abi,
): Promise<WitnessMap> {
  const mapped: PrivateKernelInnerInputType = {
    previous_kernel: mapPrivateKernelDataToNoir(
      privateKernelInnerCircuitPrivateInputs.previousKernel,
    ),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelInnerCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    private_call: mapPrivateCallDataToNoir(privateKernelInnerCircuitPrivateInputs.privateCall),
    app_public_inputs: mapPrivateCircuitPublicInputsToNoir(
      privateKernelInnerCircuitPrivateInputs.privateCall.publicInputs,
    ),
  }
  pushTestData("private-kernel-inner", mapped)
  const initialWitnessMap = await abiEncode(privateKernelInnerAbi, mapped)
  return initialWitnessMap
}

/**
 * Converts the inputs of the private kernel reset circuit into a witness map
 * @param inputs - The private kernel inputs.
 * @returns The witness map
 */
export async function convertPrivateKernelResetInputsToWitnessMapWithAbi<
  NH_RR_PENDING extends number,
  NH_RR_SETTLED extends number,
  NLL_RR_PENDING extends number,
  NLL_RR_SETTLED extends number,
  KEY_VALIDATION_HINTS_LEN extends number,
  TRANSIENT_DATA_HINTS_LEN extends number,
>(
  privateKernelResetCircuitPrivateInputs: PrivateKernelResetCircuitPrivateInputsVariants<
    NH_RR_PENDING,
    NH_RR_SETTLED,
    NLL_RR_PENDING,
    NLL_RR_SETTLED,
    KEY_VALIDATION_HINTS_LEN,
    TRANSIENT_DATA_HINTS_LEN
  >,
  resetAbi: Abi,
): Promise<WitnessMap> {
  const mapped: InputMap = {
    previous_kernel: mapPrivateKernelDataToNoir(
      privateKernelResetCircuitPrivateInputs.previousKernel,
    ),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelResetCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    padded_side_effects: mapPaddedSideEffectsToNoir(
      privateKernelResetCircuitPrivateInputs.paddedSideEffects,
    ),
    hints: mapPrivateKernelResetHintsToNoir(privateKernelResetCircuitPrivateInputs.hints),
  }
  const initialWitnessMap = await abiEncode(resetAbi, mapped)
  return initialWitnessMap
}

/**
 * Converts the inputs of the private kernel tail circuit into a witness map
 * @param inputs - The private kernel inputs.
 * @returns The witness map
 */
export async function convertPrivateKernelTailInputsToWitnessMapWithAbi(
  privateKernelTailCircuitPrivateInputs: PrivateKernelTailCircuitPrivateInputs,
  privateKernelTailAbi: Abi,
): Promise<WitnessMap> {
  const mapped: PrivateKernelTailInputType = {
    previous_kernel: mapPrivateKernelDataToNoir(
      privateKernelTailCircuitPrivateInputs.previousKernel,
    ),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelTailCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    include_by_timestamp_upper_bound: mapU64ToNoir(
      privateKernelTailCircuitPrivateInputs.includeByTimestampUpperBound,
    ),
  }
  pushTestData("private-kernel-tail", mapped)
  const initialWitnessMap = await abiEncode(privateKernelTailAbi, mapped)
  return initialWitnessMap
}

/**
 * Converts the inputs of the private kernel tail to public circuit into a witness map
 * @param inputs - The private kernel inputs.
 * @returns The witness map
 */
export async function convertPrivateKernelTailToPublicInputsToWitnessMapWithAbi(
  privateKernelTailToPublicCircuitPrivateInputs: PrivateKernelTailCircuitPrivateInputs,
  privateKernelTailToPublicAbi: Abi,
): Promise<WitnessMap> {
  const mapped: PrivateKernelTailToPublicInputType = {
    previous_kernel: mapPrivateKernelDataToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.previousKernel,
    ),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    padded_side_effect_amounts: mapPaddedSideEffectAmountsToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.paddedSideEffectAmounts,
    ),
    include_by_timestamp_upper_bound: mapU64ToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.includeByTimestampUpperBound,
    ),
  }
  pushTestData("private-kernel-tail-to-public", mapped)
  const initialWitnessMap = await abiEncode(privateKernelTailToPublicAbi, mapped)
  return initialWitnessMap
}

export async function convertHidingKernelToRollupInputsToWitnessMapWithAbi(
  inputs: HidingKernelToRollupPrivateInputs,
  abi: Abi,
): Promise<WitnessMap> {
  const mapped: HidingKernelToRollupInputType = {
    previous_kernel_public_inputs: mapPrivateToRollupKernelCircuitPublicInputsToNoir(
      inputs.previousKernelPublicInputs,
    ),
    previous_kernel_vk_data: mapVkDataToNoir(inputs.previousKernelVkData, MEGA_VK_LENGTH_IN_FIELDS),
  }
  return await abiEncode(abi, mapped)
}

export async function convertHidingKernelPublicInputsToWitnessMapWithAbi(
  inputs: HidingKernelToPublicPrivateInputs,
  abi: Abi,
): Promise<WitnessMap> {
  const mapped: HidingKernelToPublicInputType = {
    previous_kernel_public_inputs: mapPrivateToPublicKernelCircuitPublicInputsToNoir(
      inputs.previousKernelPublicInputs,
    ),
    previous_kernel_vk_data: mapVkDataToNoir(inputs.previousKernelVkData, MEGA_VK_LENGTH_IN_FIELDS),
  }
  return await abiEncode(abi, mapped)
}

/**
 * Converts the outputs of the private kernel init circuit from a witness map.
 * @param outputs - The private kernel outputs as a witness map.
 * @returns The public inputs.
 */
export async function convertPrivateKernelInitOutputsFromWitnessMapWithAbi(
  outputs: WitnessMap | { witness: WitnessMap; witnessBinary?: Uint8Array },
  privateKernelInitAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  // console.log(`[convertPrivateKernelInitOutputsFromWitnessMapWithAbi] Called with:`, {
  //   hasOutputs: !!outputs,
  //   outputsType: outputs?.constructor?.name,
  //   outputsSize: outputs?.size,
  //   hasAbi: !!privateKernelInitAbi,
  // })

  // ⚡ OPTIMIZATION: Use binary witness path if available (saves ~130ms!)
  let decodedInputs: DecodedInputs
  if ((outputs as any).witnessBinary instanceof Uint8Array) {
    // Fast path: Use binary witness directly
    decodedInputs = await abiDecodeBinary(privateKernelInitAbi, (outputs as any).witnessBinary)
  } else {
    // Legacy path: Convert WitnessMap
    const witnessMap = outputs instanceof Map ? outputs : (outputs as any).witness
    decodedInputs = await abiDecode(privateKernelInitAbi, witnessMap)
  }

  // Cast the inputs as the return type
  const returnType = decodedInputs.return_value as PrivateKernelInitReturnType

  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType)
}

/**
 * Converts the outputs of the private kernel inner circuit from a witness map.
 * @param outputs - The private kernel outputs as a witness map.
 * @returns The public inputs.
 */
export async function convertPrivateKernelInnerOutputsFromWitnessMapWithAbi(
  outputs: WitnessMap | { witness: WitnessMap; witnessBinary?: Uint8Array },
  privateKernelInnerAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  // ⚡ OPTIMIZATION: Use binary witness path if available (saves ~130ms!)
  let decodedInputs: DecodedInputs
  if ((outputs as any).witnessBinary instanceof Uint8Array) {
    decodedInputs = await abiDecodeBinary(privateKernelInnerAbi, (outputs as any).witnessBinary)
  } else {
    const witnessMap = outputs instanceof Map ? outputs : (outputs as any).witness
    decodedInputs = await abiDecode(privateKernelInnerAbi, witnessMap)
  }

  // Cast the inputs as the return type
  const returnType = decodedInputs.return_value as PrivateKernelInnerReturnType

  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType)
}

/**
 * Converts the outputs of the private kernel reset circuit from a witness map.
 * @param outputs - The private kernel outputs as a witness map.
 * @returns The public inputs.
 */
export async function convertPrivateKernelResetOutputsFromWitnessMapWithAbi(
  outputs: WitnessMap | { witness: WitnessMap; witnessBinary?: Uint8Array },
  resetAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  // ⚡ OPTIMIZATION: Use binary witness path if available (saves ~130ms!)
  let decodedInputs: DecodedInputs
  if ((outputs as any).witnessBinary instanceof Uint8Array) {
    decodedInputs = await abiDecodeBinary(resetAbi, (outputs as any).witnessBinary)
  } else {
    const witnessMap = outputs instanceof Map ? outputs : (outputs as any).witness
    decodedInputs = await abiDecode(resetAbi, witnessMap)
  }

  // Cast the inputs as the return type
  const returnType = decodedInputs.return_value as PrivateKernelResetReturnType

  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType)
}

/**
 * Converts the outputs of the private kernel tail circuit from a witness map.
 * @param outputs - The private kernel outputs as a witness map.
 * @returns The public inputs.
 */
export async function convertPrivateKernelTailOutputsFromWitnessMapWithAbi(
  outputs: WitnessMap | { witness: WitnessMap; witnessBinary?: Uint8Array },
  privateKernelTailAbi: Abi,
): Promise<PrivateKernelTailCircuitPublicInputs> {
  // ⚡ OPTIMIZATION: Use binary witness path if available (saves ~130ms!)
  let decodedInputs: DecodedInputs
  if ((outputs as any).witnessBinary instanceof Uint8Array) {
    decodedInputs = await abiDecodeBinary(privateKernelTailAbi, (outputs as any).witnessBinary)
  } else {
    const witnessMap = outputs instanceof Map ? outputs : (outputs as any).witness
    decodedInputs = await abiDecode(privateKernelTailAbi, witnessMap)
  }

  // Cast the inputs as the return type
  const returnType = decodedInputs.return_value as PrivateKernelTailReturnType

  return mapPrivateKernelTailCircuitPublicInputsForRollupFromNoir(returnType)
}

/**
 * Converts the outputs of the private kernel tail for public circuit from a witness map.
 * @param outputs - The private kernel outputs as a witness map.
 * @returns The public inputs.
 */
export async function convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi(
  outputs: WitnessMap | { witness: WitnessMap; witnessBinary?: Uint8Array },
  privateKernelTailToPublicAbi: Abi,
): Promise<PrivateKernelTailCircuitPublicInputs> {
  // ⚡ OPTIMIZATION: Use binary witness path if available (saves ~130ms!)
  let decodedInputs: DecodedInputs
  if ((outputs as any).witnessBinary instanceof Uint8Array) {
    decodedInputs = await abiDecodeBinary(
      privateKernelTailToPublicAbi,
      (outputs as any).witnessBinary,
    )
  } else {
    const witnessMap = outputs instanceof Map ? outputs : (outputs as any).witness
    decodedInputs = await abiDecode(privateKernelTailToPublicAbi, witnessMap)
  }

  // Cast the inputs as the return type
  const returnType = decodedInputs.return_value as PrivateKernelTailToPublicReturnType

  return mapPrivateKernelTailCircuitPublicInputsForPublicFromNoir(returnType)
}

/**
 * Foreign call handler for protocol circuits.
 * Implements oracle functions that protocol circuits may call during simulation.
 */
export const foreignCallHandler = async (name: string, inputs: string[][]): Promise<string[][]> => {
  // console.log("foreignCallHandler in internalized/client.ts", name)
  switch (name) {
    case "noOp":
      // No operation - just return empty array
      // This is used by protocol circuits for debugging/logging purposes
      return []
    default:
      throw new Error(`Unknown foreign call in protocol circuit: ${name}`)
  }
}
