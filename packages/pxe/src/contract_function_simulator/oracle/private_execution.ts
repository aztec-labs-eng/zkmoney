import { PRIVATE_CIRCUIT_PUBLIC_INPUTS_LENGTH, PRIVATE_CONTEXT_INPUTS_LENGTH } from '@aztec/constants';
import { Fr } from '@aztec/foundation/fields';
import { createLogger } from '@aztec/foundation/log';
import { Timer } from '@aztec/foundation/timer';
import { ProtocolContractAddress } from '@aztec/protocol-contracts';
import {
  type ACVMWitness,
  type CircuitSimulator,
  ExecutionError,
  extractCallStack,
  resolveAssertionMessageFromError,
  witnessMapToFields,
} from '@aztec/simulator/client';
import {
  type FunctionArtifact,
  type FunctionArtifactWithContractName,
  type FunctionSelector,
  countArgumentsSize,
} from '@aztec/stdlib/abi';
import type { AztecAddress } from '@aztec/stdlib/aztec-address';
import type { ContractInstance } from '@aztec/stdlib/contract';
import {
  DELAYED_PUBLIC_MUTABLE_VALUES_LEN,
  DelayedPublicMutableValues,
  DelayedPublicMutableValuesWithHash,
} from '@aztec/stdlib/delayed-public-mutable';
import type { AztecNode } from '@aztec/stdlib/interfaces/client';
import { PrivateCircuitPublicInputs } from '@aztec/stdlib/kernel';
import type { CircuitWitnessGenerationStats } from '@aztec/stdlib/stats';
import { BlockHeader, PrivateCallExecutionResult } from '@aztec/stdlib/tx';
import type { UInt64 } from '@aztec/stdlib/types';

import type { ExecutionDataProvider } from '../execution_data_provider.js';
import { Oracle } from './oracle.js';
import type { PrivateExecutionOracle } from './private_execution_oracle.js';

/**
 * Execute a private function and return the execution result.
 * This does not execute any kernel circuits; only the user functions.
 *
 * If this private function execution results in any nested private function calls,
 * those nested calls are made via oracle calls to the `privateCallPrivateFunction` oracle,
 * which in turn makes corresponding further calls to this function.
 */
export async function executePrivateFunction(
  simulator: CircuitSimulator,
  privateExecutionOracle: PrivateExecutionOracle,
  artifact: FunctionArtifactWithContractName,
  contractAddress: AztecAddress,
  functionSelector: FunctionSelector,
  log = createLogger('simulator:private_execution'),
): Promise<PrivateCallExecutionResult> {
  const functionName = await privateExecutionOracle.getDebugFunctionName();
  log.verbose(`Executing private function ${functionName}`, { contract: contractAddress });
  console.log(`Executing private function ${functionName}`);
  const initialWitness = privateExecutionOracle.getInitialWitness(artifact);
  const acvmCallback = new Oracle(privateExecutionOracle);
  const timer = new Timer();
  const t_circuit_start = Date.now();
  const acirExecutionResult = await simulator
    .executeUserCircuit(initialWitness, artifact, acvmCallback.toACIRCallback())
    .catch((err: Error) => {
      err.message = resolveAssertionMessageFromError(err, artifact);
      throw new ExecutionError(
        err.message,
        {
          contractAddress,
          functionSelector,
        },
        extractCallStack(err, artifact.debug),
        { cause: err },
      );
    });
  const t_circuit_end = Date.now();
  const duration = timer.ms();

  // Log breakdown: WASM vs Oracle time
  let oracleTime = 0;
  if (acirExecutionResult.oracles) {
    // Sum all oracle call times across all oracle functions
    oracleTime = Object.values(acirExecutionResult.oracles).reduce(
      (total, stats) => total + stats.times.reduce((sum, t) => sum + t, 0),
      0,
    );
  }
  const wasmTime = duration - oracleTime;
  console.log(`[Perf][ExecutePrivate][${functionName}] TOTAL: ${duration}ms`);
  console.log(
    `[Perf][ExecutePrivate][${functionName}] ├─ Pure WASM: ${wasmTime}ms (${((wasmTime / duration) * 100).toFixed(
      1,
    )}%)`,
  );
  console.log(
    `[Perf][ExecutePrivate][${functionName}] └─ Oracle callbacks: ${oracleTime.toFixed(1)}ms (${(
      (oracleTime / duration) *
      100
    ).toFixed(1)}%)`,
  );

  const t_postprocess_start = Date.now();

  const t_extract_start = Date.now();
  const partialWitness = acirExecutionResult.partialWitness;
  const publicInputs = extractPrivateCircuitPublicInputs(artifact, partialWitness);
  const t_extract_end = Date.now();
  // console.log(
  //   `[Perf][ExecutePrivate][${functionName}] extractPrivateCircuitPublicInputs: ${t_extract_end - t_extract_start}ms`,
  // );

  // TODO (alexg) estimate this size
  const t_witness_start = Date.now();
  const initialWitnessSize = witnessMapToFields(initialWitness).length * Fr.SIZE_IN_BYTES;
  const t_witness_end = Date.now();
  // console.log(`[Perf][ExecutePrivate][${functionName}] witnessMapToFields: ${t_witness_end - t_witness_start}ms`);

  log.debug(`Ran external function ${contractAddress.toString()}:${functionSelector}`, {
    circuitName: 'app-circuit',
    duration,
    eventName: 'circuit-witness-generation',
    inputSize: initialWitnessSize,
    outputSize: publicInputs.toBuffer().length,
    appCircuitName: functionName,
  } satisfies CircuitWitnessGenerationStats);

  const t_logs_start = Date.now();
  const contractClassLogs = privateExecutionOracle.getContractClassLogs();
  const t_logs_end = Date.now();
  // console.log(`[Perf][ExecutePrivate][${functionName}] getContractClassLogs: ${t_logs_end - t_logs_start}ms`);

  const t_cache_start = Date.now();
  const rawReturnValues = await privateExecutionOracle.privateLoadFromExecutionCache(publicInputs.returnsHash);
  const t_cache_end = Date.now();
  // console.log(
  //   `[Perf][ExecutePrivate][${functionName}] privateLoadFromExecutionCache: ${t_cache_end - t_cache_start}ms`,
  // );

  const t_gather_start = Date.now();
  const noteHashLeafIndexMap = privateExecutionOracle.getNoteHashLeafIndexMap();
  const newNotes = privateExecutionOracle.getNewNotes();
  const noteHashNullifierCounterMap = privateExecutionOracle.getNoteHashNullifierCounterMap();
  const offchainEffects = privateExecutionOracle.getOffchainEffects();
  const preTags = privateExecutionOracle.getUsedPreTags();
  const nestedExecutionResults = privateExecutionOracle.getNestedExecutionResults();
  const t_gather_end = Date.now();
  // console.log(`[Perf][ExecutePrivate][${functionName}] gather oracle results: ${t_gather_end - t_gather_start}ms`);

  const t_subtract_start = Date.now();
  let timerSubtractionList = nestedExecutionResults;
  let witgenTime = duration;

  // Due to the recursive nature of execution, we have to subtract the time taken by nested calls
  while (timerSubtractionList.length > 0) {
    witgenTime -= timerSubtractionList.reduce((acc, nested) => acc + (nested.profileResult?.timings.witgen ?? 0), 0);
    timerSubtractionList = timerSubtractionList.flatMap(nested => nested.nestedExecutionResults ?? []);
  }
  const t_subtract_end = Date.now();
  // console.log(`[Perf][ExecutePrivate][${functionName}] time subtraction calc: ${t_subtract_end - t_subtract_start}ms`);

  const t_postprocess_end = Date.now();
  // console.log(
  //   `[Perf][ExecutePrivate][${functionName}] TOTAL post-processing: ${t_postprocess_end - t_postprocess_start}ms`,
  // );

  log.debug(`Returning from call to ${contractAddress.toString()}:${functionSelector}`);

  return new PrivateCallExecutionResult(
    artifact.bytecode,
    Buffer.from(artifact.verificationKey!, 'base64'),
    partialWitness,
    publicInputs,
    noteHashLeafIndexMap,
    newNotes,
    noteHashNullifierCounterMap,
    rawReturnValues,
    offchainEffects,
    preTags,
    nestedExecutionResults,
    contractClassLogs,
    {
      timings: {
        witgen: witgenTime,
        oracles: acirExecutionResult.oracles,
      },
    },
  );
}

/**
 * Get the private circuit public inputs from the partial witness.
 * @param artifact - The function artifact
 * @param partialWitness - The partial witness, result of simulating the function.
 * @returns - The public inputs.
 */
export function extractPrivateCircuitPublicInputs(
  artifact: FunctionArtifact,
  partialWitness: ACVMWitness,
): PrivateCircuitPublicInputs {
  const parametersSize = countArgumentsSize(artifact) + PRIVATE_CONTEXT_INPUTS_LENGTH;
  const returnsSize = PRIVATE_CIRCUIT_PUBLIC_INPUTS_LENGTH;
  const returnData = [];
  // Return values always appear in the witness after arguments.
  for (let i = parametersSize; i < parametersSize + returnsSize; i++) {
    const returnedField = partialWitness.get(i);
    if (returnedField === undefined) {
      throw new Error(`Missing return value for index ${i}`);
    }
    returnData.push(Fr.fromString(returnedField));
  }
  return PrivateCircuitPublicInputs.fromFields(returnData);
}

/**
 * Parallel version of DelayedPublicMutableValues.readFromTree()
 * Uses Promise.all to fetch all storage slots in parallel instead of sequentially.
 * This is ~3x faster (900ms → 300ms per contract).
 *
 * @param delayedPublicMutableSlot - The base storage slot
 * @param readStorage - Function to read a single storage slot
 * @returns DelayedPublicMutableValues instance
 */
export async function readDelayedPublicMutableValuesParallel(
  delayedPublicMutableSlot: Fr,
  readStorage: (storageSlot: Fr) => Promise<Fr>,
): Promise<DelayedPublicMutableValues> {
  // Launch all reads in parallel (instead of sequential await in stdlib)
  const promises = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    promises.push(readStorage(delayedPublicMutableSlot.add(new Fr(i))));
  }
  const fields = await Promise.all(promises);
  return DelayedPublicMutableValues.fromFields(fields);
}

/**
 * Read the current class id of a contract from the execution data provider or AztecNode. If not found, class id
 * from the instance is used.
 * @param contractAddress - The address of the contract to read the class id for.
 * @param instance - The instance of the contract.
 * @param executionDataProvider - The execution data provider.
 * @param blockNumber - The block number at which to load the DelayedPublicMutable storing the class id.
 * @param timestamp - The timestamp at which to obtain the class id from the DelayedPublicMutable.
 * @returns The current class id.
 */
export async function readCurrentClassId(
  contractAddress: AztecAddress,
  instance: ContractInstance,
  executionDataProvider: ExecutionDataProvider | AztecNode,
  blockNumber: number,
  timestamp: UInt64,
) {
  const t_get_slots_start = Date.now();
  const { delayedPublicMutableSlot } = await DelayedPublicMutableValuesWithHash.getContractUpdateSlots(contractAddress);
  const t_get_slots_end = Date.now();
  console.log(`[Perf][readCurrentClassId] getContractUpdateSlots: ${t_get_slots_end - t_get_slots_start}ms`);
  console.log(
    `[StorageSlots] Base slot for contract ${contractAddress.toString().slice(0, 10)}...: ${delayedPublicMutableSlot
      .toString()
      .slice(0, 10)}...`,
  );

  const t_read_tree_start = Date.now();
  // Use parallel version for 3x speedup (900ms → 300ms)
  const delayedPublicMutableValues = await readDelayedPublicMutableValuesParallel(delayedPublicMutableSlot, slot =>
    executionDataProvider.getPublicStorageAt(blockNumber, ProtocolContractAddress.ContractInstanceRegistry, slot),
  );
  const t_read_tree_end = Date.now();
  console.log(
    `[Perf][readCurrentClassId] readFromTree (3× getPublicStorageAt PARALLEL): ${
      t_read_tree_end - t_read_tree_start
    }ms`,
  );

  const t_get_current_start = Date.now();
  let currentClassId = delayedPublicMutableValues.svc.getCurrentAt(timestamp)[0];
  if (currentClassId.isZero()) {
    currentClassId = instance.originalContractClassId;
  }
  const t_get_current_end = Date.now();
  console.log(`[Perf][readCurrentClassId] getCurrentAt + fallback: ${t_get_current_end - t_get_current_start}ms`);

  return currentClassId;
}

/**
 * Verify that the current class id of a contract obtained from AztecNode is the same as the one in the execution data
 * provider (i.e. PXE).
 * @param contractAddress - The address of the contract to verify class id for.
 * @param executionDataProvider - The execution data provider.
 * @param header - The header of the block at which to verify the current class id. If not provided, the anchor block
 * header of the execution data provider is used.
 */
export async function verifyCurrentClassId(
  contractAddress: AztecAddress,
  executionDataProvider: ExecutionDataProvider,
  header?: BlockHeader,
) {
  const t_total_start = Date.now();
  console.log(`\n[Perf][verifyCurrentClassId] ======== Verifying: ${contractAddress} ========`);
  console.log(`[StorageContext] 🔍 PHASE: verifyCurrentClassId (SIMULATION)`);
  console.log(
    `[Cache][DEBUG] 🔍 SIMULATION | Using executionDataProvider instance: ${
      (executionDataProvider as any).instanceId || 'NO_INSTANCE_ID'
    }`,
  );

  const t_header_start = Date.now();
  header = header ?? (await executionDataProvider.getAnchorBlockHeader());
  const t_header_end = Date.now();
  console.log(`[Perf][verifyCurrentClassId] getAnchorBlockHeader: ${t_header_end - t_header_start}ms`);

  const t_instance_start = Date.now();
  const instance = await executionDataProvider.getContractInstance(contractAddress);
  const t_instance_end = Date.now();
  console.log(`[Perf][verifyCurrentClassId] getContractInstance: ${t_instance_end - t_instance_start}ms`);

  const t_read_start = Date.now();
  const currentClassId = await readCurrentClassId(
    contractAddress,
    instance,
    executionDataProvider,
    header.globalVariables.blockNumber,
    header.globalVariables.timestamp,
  );
  const t_read_end = Date.now();
  console.log(`[Perf][verifyCurrentClassId] readCurrentClassId: ${t_read_end - t_read_start}ms`);

  const t_compare_start = Date.now();
  if (!instance.currentContractClassId.equals(currentClassId)) {
    throw new Error(
      `Contract ${contractAddress} is outdated, current class id is ${currentClassId}, local class id is ${instance.currentContractClassId}`,
    );
  }
  const t_compare_end = Date.now();
  console.log(`[Perf][verifyCurrentClassId] class ID comparison: ${t_compare_end - t_compare_start}ms`);

  const t_total_end = Date.now();
  console.log(`[Perf][verifyCurrentClassId] TOTAL: ${t_total_end - t_total_start}ms\n`);
}
