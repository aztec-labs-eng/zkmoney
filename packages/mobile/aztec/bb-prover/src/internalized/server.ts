// /**
//  * Internalized version of @aztec/noir-protocol-circuits-types/src/execution/server.ts
//  * Modified to use async abiEncode/abiDecode from noirc_abi_rn
//  */

// import { pushTestData } from "@aztec/foundation/testing"
// import type { WitnessMap } from "@aztec/noir-acvm_js"
// import { abiDecode, abiEncode } from "@aztec/noir-noirc_abi"
// import type { BaseParityInputs, ParityPublicInputs, RootParityInputs } from "@aztec/stdlib/parity"
// import type {
//   BaseOrMergeRollupPublicInputs,
//   BlockMergeRollupInputs,
//   BlockRootOrBlockMergePublicInputs,
//   BlockRootRollupInputs,
//   EmptyBlockRootRollupInputs,
//   MergeRollupInputs,
//   PaddingBlockRootRollupInputs,
//   PrivateBaseRollupInputs,
//   PublicBaseRollupInputs,
//   RootRollupInputs,
//   RootRollupPublicInputs,
//   SingleTxBlockRootRollupInputs,
// } from "@aztec/stdlib/rollup"

// import {
//   ServerCircuitArtifacts,
//   SimulatedServerCircuitArtifacts,
// } from "@aztec/noir-protocol-circuits-types/server"
// // Import conversion functions directly from the conversion module
// // These are not all exported through the main server entrypoint
// import {
//   mapBaseOrMergeRollupPublicInputsFromNoir,
//   mapBaseParityInputsToNoir,
//   mapBlockMergeRollupInputsToNoir,
//   mapBlockRootOrBlockMergePublicInputsFromNoir,
//   mapBlockRootRollupInputsToNoir,
//   mapEmptyBlockRootRollupInputsToNoir,
//   mapMergeRollupInputsToNoir,
//   mapPaddingBlockRootRollupInputsToNoir,
//   mapParityPublicInputsFromNoir,
//   mapPrivateBaseRollupInputsToNoir,
//   mapPublicBaseRollupInputsToNoir,
//   mapRootParityInputsToNoir,
//   mapRootRollupInputsToNoir,
//   mapRootRollupPublicInputsFromNoir,
//   mapSingleTxBlockRootRollupInputsToNoir,
// } from "./conversion/server.js"
// import type {
//   ParityBaseReturnType,
//   ParityRootReturnType,
//   RollupBasePrivateReturnType,
//   RollupBasePublicReturnType,
//   RollupBlockMergeReturnType,
//   RollupBlockRootEmptyReturnType,
//   RollupBlockRootReturnType,
//   RollupBlockRootSingleTxReturnType,
//   RollupMergeReturnType,
//   RollupRootReturnType,
// } from "@aztec/noir-protocol-circuits-types/types"

// // DecodedInputs type definition (not exported from main package)
// type DecodedInputs = {
//   return_value: any
//   inputs: Record<string, any>
// }

// export { mapAvmCircuitPublicInputsToNoir } from "@aztec/noir-protocol-circuits-types/server"

// /**
//  * Converts the inputs of the base parity circuit into a witness map.
//  * @param inputs - The base parity inputs.
//  * @returns The witness map
//  */
// export async function convertBaseParityInputsToWitnessMap(
//   inputs: BaseParityInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapBaseParityInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.BaseParityArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the root parity circuit into a witness map.
//  * @param inputs - The root parity inputs.
//  * @returns The witness map
//  */
// export async function convertRootParityInputsToWitnessMap(
//   inputs: RootParityInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapRootParityInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.RootParityArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// export async function convertPrivateBaseRollupInputsToWitnessMap(
//   inputs: PrivateBaseRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapPrivateBaseRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.PrivateBaseRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// export async function convertSimulatedPrivateBaseRollupInputsToWitnessMap(
//   inputs: PrivateBaseRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapPrivateBaseRollupInputsToNoir(inputs)
//   pushTestData("rollup-base-private", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(
//     SimulatedServerCircuitArtifacts.PrivateBaseRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// export async function convertPublicBaseRollupInputsToWitnessMap(
//   inputs: PublicBaseRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapPublicBaseRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.PublicBaseRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// export async function convertSimulatedPublicBaseRollupInputsToWitnessMap(
//   inputs: PublicBaseRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapPublicBaseRollupInputsToNoir(inputs)
//   pushTestData("rollup-base-public", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(
//     SimulatedServerCircuitArtifacts.PublicBaseRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the merge rollup circuit into a witness map.
//  * @param inputs - The merge rollup inputs.
//  * @returns The witness map
//  */
// export async function convertMergeRollupInputsToWitnessMap(
//   inputs: MergeRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapMergeRollupInputsToNoir(inputs)
//   pushTestData("rollup-merge", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.MergeRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the block root rollup circuit into a witness map.
//  * @param inputs - The block root rollup inputs.
//  * @returns The witness map
//  */
// export async function convertBlockRootRollupInputsToWitnessMap(
//   inputs: BlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapBlockRootRollupInputsToNoir(inputs)
//   pushTestData("rollup-block-root", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.BlockRootRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the simulated block root rollup circuit into a witness map.
//  * @param inputs - The block root rollup inputs.
//  * @returns The witness map
//  */
// export async function convertSimulatedBlockRootRollupInputsToWitnessMap(
//   inputs: BlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapBlockRootRollupInputsToNoir(inputs)
//   pushTestData("rollup-block-root", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(
//     SimulatedServerCircuitArtifacts.BlockRootRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// export async function convertSingleTxBlockRootRollupInputsToWitnessMap(
//   inputs: SingleTxBlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapSingleTxBlockRootRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(
//     ServerCircuitArtifacts.SingleTxBlockRootRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// export async function convertSimulatedSingleTxBlockRootRollupInputsToWitnessMap(
//   inputs: SingleTxBlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapSingleTxBlockRootRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(
//     SimulatedServerCircuitArtifacts.SingleTxBlockRootRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the empty block root rollup circuit into a witness map.
//  * @param inputs - The empty block root rollup inputs.
//  * @returns The witness map
//  */
// export async function convertEmptyBlockRootRollupInputsToWitnessMap(
//   inputs: EmptyBlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapEmptyBlockRootRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(
//     ServerCircuitArtifacts.EmptyBlockRootRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// export async function convertPaddingBlockRootRollupInputsToWitnessMap(
//   inputs: PaddingBlockRootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapPaddingBlockRootRollupInputsToNoir(inputs)
//   const initialWitnessMap = await abiEncode(
//     ServerCircuitArtifacts.PaddingBlockRootRollupArtifact.abi,
//     {
//       inputs: mapped as any,
//     },
//   )
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the block merge rollup circuit into a witness map.
//  * @param inputs - The block merge rollup inputs.
//  * @returns The witness map
//  */
// export async function convertBlockMergeRollupInputsToWitnessMap(
//   inputs: BlockMergeRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapBlockMergeRollupInputsToNoir(inputs)
//   pushTestData("rollup-block-merge", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.BlockMergeRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// /**
//  * Converts the inputs of the root rollup circuit into a witness map.
//  * @param inputs - The root rollup inputs.
//  * @returns The witness map
//  */
// export async function convertRootRollupInputsToWitnessMap(
//   inputs: RootRollupInputs,
// ): Promise<WitnessMap> {
//   const mapped = mapRootRollupInputsToNoir(inputs)
//   pushTestData("rollup-root", { inputs: mapped })
//   const initialWitnessMap = await abiEncode(ServerCircuitArtifacts.RootRollupArtifact.abi, {
//     inputs: mapped as any,
//   })
//   return initialWitnessMap
// }

// /**
//  * Converts the outputs of the simulated base rollup circuit from a witness map.
//  * @param outputs - The base rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertSimulatedPrivateBaseRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BaseOrMergeRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     SimulatedServerCircuitArtifacts.PrivateBaseRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBasePrivateReturnType

//   return mapBaseOrMergeRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the base rollup circuit from a witness map.
//  * @param outputs - The base rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertPrivateBaseRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BaseOrMergeRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.PrivateBaseRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBasePrivateReturnType

//   return mapBaseOrMergeRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the simulated base rollup circuit from a witness map.
//  * @param outputs - The base rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertSimulatedPublicBaseRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BaseOrMergeRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     SimulatedServerCircuitArtifacts.PublicBaseRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBasePublicReturnType

//   return mapBaseOrMergeRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the base rollup circuit from a witness map.
//  * @param outputs - The base rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertPublicBaseRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BaseOrMergeRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.PublicBaseRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBasePublicReturnType

//   return mapBaseOrMergeRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the merge rollup circuit from a witness map.
//  * @param outputs - The merge rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertMergeRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BaseOrMergeRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.MergeRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupMergeReturnType

//   return mapBaseOrMergeRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the empty block root rollup circuit from a witness map.
//  * @param outputs - The block root rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertEmptyBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.EmptyBlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootEmptyReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// export async function convertPaddingBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.PaddingBlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootEmptyReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the simulated block root rollup circuit from a witness map.
//  * @param outputs - The block root rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertSimulatedBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     SimulatedServerCircuitArtifacts.BlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the block root rollup circuit from a witness map.
//  * @param outputs - The block root rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.BlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// export async function convertSimulatedSingleTxBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     SimulatedServerCircuitArtifacts.SingleTxBlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootSingleTxReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// export async function convertSingleTxBlockRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.SingleTxBlockRootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockRootSingleTxReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the block merge rollup circuit from a witness map.
//  * @param outputs - The block merge rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertBlockMergeRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<BlockRootOrBlockMergePublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.BlockMergeRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupBlockMergeReturnType

//   return mapBlockRootOrBlockMergePublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the root rollup circuit from a witness map.
//  * @param outputs - The root rollup outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertRootRollupOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<RootRollupPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.RootRollupArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as RollupRootReturnType

//   return mapRootRollupPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the base parity circuit from a witness map.
//  * @param outputs - The base parity outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertBaseParityOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<ParityPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.BaseParityArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as ParityBaseReturnType

//   return mapParityPublicInputsFromNoir(returnType)
// }

// /**
//  * Converts the outputs of the root parity circuit from a witness map.
//  * @param outputs - The root parity outputs as a witness map.
//  * @returns The public inputs.
//  */
// export async function convertRootParityOutputsFromWitnessMap(
//   outputs: WitnessMap,
// ): Promise<ParityPublicInputs> {
//   // Decode the witness map into two fields, the return values and the inputs
//   const decodedInputs: DecodedInputs = await abiDecode(
//     ServerCircuitArtifacts.RootParityArtifact.abi,
//     outputs,
//   )

//   // Cast the inputs as the return type
//   const returnType = decodedInputs.return_value as ParityRootReturnType

//   return mapParityPublicInputsFromNoir(returnType)
// }
