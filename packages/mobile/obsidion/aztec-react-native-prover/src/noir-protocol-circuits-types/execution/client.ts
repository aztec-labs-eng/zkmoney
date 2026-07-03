/**
 * Internalized version of @aztec/noir-protocol-circuits-types/src/execution/client.ts
 * Modified to use async abiEncode/abiDecode from noirc_abi_rn
 */

import { MEGA_VK_LENGTH_IN_FIELDS } from '@aztec/constants';
import { pushTestData } from '@aztec/foundation/testing';
import type { WitnessMap } from '@aztec/noir-acvm_js';
import { abiDecode, abiEncode, type WitnessInput } from '@aztec/noir-noirc_abi';
import type { Abi, InputMap } from '@aztec/noir-types';
import type {
  HidingKernelToPublicPrivateInputs,
  HidingKernelToRollupPrivateInputs,
  PrivateKernelCircuitPublicInputs,
  PrivateKernelInit2CircuitPrivateInputs,
  PrivateKernelInit3CircuitPrivateInputs,
  PrivateKernelInitCircuitPrivateInputs,
  PrivateKernelInner2CircuitPrivateInputs,
  PrivateKernelInner3CircuitPrivateInputs,
  PrivateKernelInnerCircuitPrivateInputs,
  PrivateKernelResetCircuitPrivateInputsVariants,
  PrivateKernelTailCircuitPrivateInputs,
  PrivateKernelTailCircuitPublicInputs,
} from '@aztec/stdlib/kernel';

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
} from '../conversion/client.js';
import {
  mapFieldToNoir,
  mapNumberToNoir,
  mapPrivateToPublicKernelCircuitPublicInputsToNoir,
  mapPrivateToRollupKernelCircuitPublicInputsToNoir,
  mapProtocolContractsToNoir,
  mapU64ToNoir,
  mapVkDataToNoir,
} from '../conversion/common.js';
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
} from '../conversion/types.js';

// DecodedInputs type definition (not exported from main package)
type DecodedInputs = {
  return_value: any;
  inputs: Record<string, any>;
};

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
    protocol_contracts: mapProtocolContractsToNoir(privateKernelInitCircuitPrivateInputs.protocolContracts),
    private_call: mapPrivateCallDataToNoir(privateKernelInitCircuitPrivateInputs.privateCall),
    is_private_only: privateKernelInitCircuitPrivateInputs.isPrivateOnly,
    first_nullifier_hint: mapFieldToNoir(privateKernelInitCircuitPrivateInputs.firstNullifierHint),
    revertible_counter_hint: mapNumberToNoir(privateKernelInitCircuitPrivateInputs.revertibleCounterHint),
    app_public_inputs: mapPrivateCircuitPublicInputsToNoir(
      privateKernelInitCircuitPrivateInputs.privateCall.publicInputs,
    ),
  };
  pushTestData('private-kernel-init', mapped);
  const initialWitnessMap = await abiEncode(privateKernelInitAbi, mapped);
  return initialWitnessMap;
}

/**
 * Converts the inputs of the batched private kernel init-2 circuit (two app calls) into a witness map.
 * Mirrors upstream v5 `execution/client.ts`; typed as InputMap because the internalized
 * conversion/types.ts predates the batched variants.
 */
export async function convertPrivateKernelInit2InputsToWitnessMapWithAbi(
  inputs: PrivateKernelInit2CircuitPrivateInputs,
  privateKernelInit2Abi: Abi,
): Promise<WitnessMap> {
  const mapped: InputMap = {
    tx_request: mapTxRequestToNoir(inputs.txRequest),
    vk_tree_root: mapFieldToNoir(inputs.vkTreeRoot),
    protocol_contracts: mapProtocolContractsToNoir(inputs.protocolContracts),
    private_call_0: mapPrivateCallDataToNoir(inputs.privateCall0),
    private_call_1: mapPrivateCallDataToNoir(inputs.privateCall1),
    is_private_only: inputs.isPrivateOnly,
    first_nullifier_hint: mapFieldToNoir(inputs.firstNullifierHint),
    revertible_counter_hint: mapNumberToNoir(inputs.revertibleCounterHint),
    app_public_inputs_0: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall0.publicInputs),
    app_public_inputs_1: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall1.publicInputs),
  };
  pushTestData('private-kernel-init-2', mapped);
  return await abiEncode(privateKernelInit2Abi, mapped);
}

/**
 * Converts the inputs of the batched private kernel init-3 circuit (three app calls) into a witness map.
 */
export async function convertPrivateKernelInit3InputsToWitnessMapWithAbi(
  inputs: PrivateKernelInit3CircuitPrivateInputs,
  privateKernelInit3Abi: Abi,
): Promise<WitnessMap> {
  const mapped: InputMap = {
    tx_request: mapTxRequestToNoir(inputs.txRequest),
    vk_tree_root: mapFieldToNoir(inputs.vkTreeRoot),
    protocol_contracts: mapProtocolContractsToNoir(inputs.protocolContracts),
    private_call_0: mapPrivateCallDataToNoir(inputs.privateCall0),
    private_call_1: mapPrivateCallDataToNoir(inputs.privateCall1),
    private_call_2: mapPrivateCallDataToNoir(inputs.privateCall2),
    is_private_only: inputs.isPrivateOnly,
    first_nullifier_hint: mapFieldToNoir(inputs.firstNullifierHint),
    revertible_counter_hint: mapNumberToNoir(inputs.revertibleCounterHint),
    app_public_inputs_0: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall0.publicInputs),
    app_public_inputs_1: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall1.publicInputs),
    app_public_inputs_2: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall2.publicInputs),
  };
  pushTestData('private-kernel-init-3', mapped);
  return await abiEncode(privateKernelInit3Abi, mapped);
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
    previous_kernel: mapPrivateKernelDataToNoir(privateKernelInnerCircuitPrivateInputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelInnerCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    private_call: mapPrivateCallDataToNoir(privateKernelInnerCircuitPrivateInputs.privateCall),
    app_public_inputs: mapPrivateCircuitPublicInputsToNoir(
      privateKernelInnerCircuitPrivateInputs.privateCall.publicInputs,
    ),
  };
  pushTestData('private-kernel-inner', mapped);
  const initialWitnessMap = await abiEncode(privateKernelInnerAbi, mapped);
  return initialWitnessMap;
}

/**
 * Converts the inputs of the batched private kernel inner-2 circuit (two app calls) into a witness map.
 */
export async function convertPrivateKernelInner2InputsToWitnessMapWithAbi(
  inputs: PrivateKernelInner2CircuitPrivateInputs,
  privateKernelInner2Abi: Abi,
): Promise<WitnessMap> {
  const mapped: InputMap = {
    previous_kernel: mapPrivateKernelDataToNoir(inputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      inputs.previousKernel.publicInputs,
    ),
    private_call_0: mapPrivateCallDataToNoir(inputs.privateCall0),
    private_call_1: mapPrivateCallDataToNoir(inputs.privateCall1),
    app_public_inputs_0: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall0.publicInputs),
    app_public_inputs_1: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall1.publicInputs),
  };
  pushTestData('private-kernel-inner-2', mapped);
  return await abiEncode(privateKernelInner2Abi, mapped);
}

/**
 * Converts the inputs of the batched private kernel inner-3 circuit (three app calls) into a witness map.
 */
export async function convertPrivateKernelInner3InputsToWitnessMapWithAbi(
  inputs: PrivateKernelInner3CircuitPrivateInputs,
  privateKernelInner3Abi: Abi,
): Promise<WitnessMap> {
  const mapped: InputMap = {
    previous_kernel: mapPrivateKernelDataToNoir(inputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      inputs.previousKernel.publicInputs,
    ),
    private_call_0: mapPrivateCallDataToNoir(inputs.privateCall0),
    private_call_1: mapPrivateCallDataToNoir(inputs.privateCall1),
    private_call_2: mapPrivateCallDataToNoir(inputs.privateCall2),
    app_public_inputs_0: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall0.publicInputs),
    app_public_inputs_1: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall1.publicInputs),
    app_public_inputs_2: mapPrivateCircuitPublicInputsToNoir(inputs.privateCall2.publicInputs),
  };
  pushTestData('private-kernel-inner-3', mapped);
  return await abiEncode(privateKernelInner3Abi, mapped);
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
    previous_kernel: mapPrivateKernelDataToNoir(privateKernelResetCircuitPrivateInputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelResetCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    padded_side_effects: mapPaddedSideEffectsToNoir(privateKernelResetCircuitPrivateInputs.paddedSideEffects),
    hints: mapPrivateKernelResetHintsToNoir(privateKernelResetCircuitPrivateInputs.hints),
  };
  const initialWitnessMap = await abiEncode(resetAbi, mapped);
  return initialWitnessMap;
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
    previous_kernel: mapPrivateKernelDataToNoir(privateKernelTailCircuitPrivateInputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelTailCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    expiration_timestamp_upper_bound: mapU64ToNoir(privateKernelTailCircuitPrivateInputs.expirationTimestampUpperBound),
  };
  pushTestData('private-kernel-tail', mapped);
  const initialWitnessMap = await abiEncode(privateKernelTailAbi, mapped);
  return initialWitnessMap;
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
    previous_kernel: mapPrivateKernelDataToNoir(privateKernelTailToPublicCircuitPrivateInputs.previousKernel),
    previous_kernel_public_inputs: mapPrivateKernelCircuitPublicInputsToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.previousKernel.publicInputs,
    ),
    padded_side_effect_amounts: mapPaddedSideEffectAmountsToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.paddedSideEffectAmounts,
    ),
    expiration_timestamp_upper_bound: mapU64ToNoir(
      privateKernelTailToPublicCircuitPrivateInputs.expirationTimestampUpperBound,
    ),
  };
  pushTestData('private-kernel-tail-to-public', mapped);
  const initialWitnessMap = await abiEncode(privateKernelTailToPublicAbi, mapped);
  return initialWitnessMap;
}

export async function convertHidingKernelToRollupInputsToWitnessMapWithAbi(
  inputs: HidingKernelToRollupPrivateInputs,
  abi: Abi,
): Promise<WitnessMap> {
  const mapped: HidingKernelToRollupInputType = {
    previous_kernel_public_inputs: mapPrivateToRollupKernelCircuitPublicInputsToNoir(inputs.previousKernelPublicInputs),
    previous_kernel_vk_data: mapVkDataToNoir(inputs.previousKernelVkData, MEGA_VK_LENGTH_IN_FIELDS),
  };
  return await abiEncode(abi, mapped);
}

export async function convertHidingKernelPublicInputsToWitnessMapWithAbi(
  inputs: HidingKernelToPublicPrivateInputs,
  abi: Abi,
): Promise<WitnessMap> {
  const mapped: HidingKernelToPublicInputType = {
    previous_kernel_public_inputs: mapPrivateToPublicKernelCircuitPublicInputsToNoir(inputs.previousKernelPublicInputs),
    previous_kernel_vk_data: mapVkDataToNoir(inputs.previousKernelVkData, MEGA_VK_LENGTH_IN_FIELDS),
  };
  return await abiEncode(abi, mapped);
}

/**
 * Converts the outputs of the private kernel init circuit from a witness map.
 * @param outputs - The private kernel outputs (WitnessMap, binary, or object with witnessBinary)
 * @returns The public inputs.
 */
export async function convertPrivateKernelInitOutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInitAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInitAbi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInitReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the batched private kernel init-2 circuit from a witness map.
 */
export async function convertPrivateKernelInit2OutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInit2Abi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInit2Abi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInitReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the batched private kernel init-3 circuit from a witness map.
 */
export async function convertPrivateKernelInit3OutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInit3Abi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInit3Abi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInitReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the private kernel inner circuit from a witness map.
 * @param outputs - The private kernel outputs (WitnessMap, binary, or object with witnessBinary)
 * @returns The public inputs.
 */
export async function convertPrivateKernelInnerOutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInnerAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInnerAbi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInnerReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the batched private kernel inner-2 circuit from a witness map.
 */
export async function convertPrivateKernelInner2OutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInner2Abi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInner2Abi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInnerReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the batched private kernel inner-3 circuit from a witness map.
 */
export async function convertPrivateKernelInner3OutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelInner3Abi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelInner3Abi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelInnerReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the private kernel reset circuit from a witness map.
 * @param outputs - The private kernel outputs (WitnessMap, binary, or object with witnessBinary)
 * @returns The public inputs.
 */
export async function convertPrivateKernelResetOutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  resetAbi: Abi,
): Promise<PrivateKernelCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(resetAbi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelResetReturnType;
  return mapPrivateKernelCircuitPublicInputsFromNoir(returnType);
}

/**
 * Converts the outputs of the private kernel tail circuit from a witness map.
 * @param outputs - The private kernel outputs (WitnessMap, binary, or object with witnessBinary)
 * @returns The public inputs.
 */
export async function convertPrivateKernelTailOutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelTailAbi: Abi,
): Promise<PrivateKernelTailCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelTailAbi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelTailReturnType;
  return mapPrivateKernelTailCircuitPublicInputsForRollupFromNoir(returnType);
}

/**
 * Converts the outputs of the private kernel tail for public circuit from a witness map.
 * @param outputs - The private kernel outputs (WitnessMap, binary, or object with witnessBinary)
 * @returns The public inputs.
 */
export async function convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi(
  outputs: WitnessInput,
  privateKernelTailToPublicAbi: Abi,
): Promise<PrivateKernelTailCircuitPublicInputs> {
  const decodedInputs: DecodedInputs = await abiDecode(privateKernelTailToPublicAbi, outputs);
  const returnType = decodedInputs.return_value as PrivateKernelTailToPublicReturnType;
  return mapPrivateKernelTailCircuitPublicInputsForPublicFromNoir(returnType);
}

/**
 * Foreign call handler for protocol circuits.
 * Implements oracle functions that protocol circuits may call during simulation.
 */
export const foreignCallHandler = async (name: string, inputs: string[][]): Promise<string[][]> => {
  switch (name) {
    case 'noOp':
      // No operation - just return empty array
      // This is used by protocol circuits for debugging/logging purposes
      return [];
    default:
      throw new Error(`Unknown foreign call in protocol circuit: ${name}`);
  }
};
