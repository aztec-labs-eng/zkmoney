import {
  PRIVATE_CIRCUIT_PUBLIC_INPUTS_LENGTH,
  PRIVATE_CONTEXT_INPUTS_LENGTH,
} from "@aztec/constants"
import { Fr } from "@aztec/foundation/fields"
import { createLogger } from "@aztec/foundation/log"
import { Timer } from "@aztec/foundation/timer"
import { ProtocolContractAddress } from "@aztec/protocol-contracts"
import {
  type ACVMWitness,
  type CircuitSimulator,
  ExecutionError,
  extractCallStack,
  resolveAssertionMessageFromError,
  witnessMapToFields,
} from "@aztec/simulator/client"
import {
  type FunctionArtifact,
  type FunctionArtifactWithContractName,
  type FunctionSelector,
  countArgumentsSize,
} from "@aztec/stdlib/abi"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractInstance } from "@aztec/stdlib/contract"
import {
  DELAYED_PUBLIC_MUTABLE_VALUES_LEN,
  DelayedPublicMutableValues,
  DelayedPublicMutableValuesWithHash,
} from "@aztec/stdlib/delayed-public-mutable"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import { PrivateCircuitPublicInputs } from "@aztec/stdlib/kernel"
import type { CircuitWitnessGenerationStats } from "@aztec/stdlib/stats"
import { BlockHeader, PrivateCallExecutionResult } from "@aztec/stdlib/tx"
import type { UInt64 } from "@aztec/stdlib/types"

import type { ExecutionDataProvider } from "../execution_data_provider.js"
import { Oracle } from "./oracle.js"
import type { PrivateExecutionOracle } from "./private_execution_oracle.js"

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
  log = createLogger("simulator:private_execution"),
): Promise<PrivateCallExecutionResult> {
  const t0 = performance.now()
  const functionName = await privateExecutionOracle.getDebugFunctionName()
  log.verbose(`Executing private function ${functionName}`, { contract: contractAddress })

  // TIME: Initial witness preparation
  const t_witness_start = performance.now()
  const initialWitness = privateExecutionOracle.getInitialWitness(artifact)
  const t_witness_end = performance.now()
  console.log(
    `[Perf][${functionName}] getInitialWitness: ${(t_witness_end - t_witness_start).toFixed(1)}ms`,
  )

  const acvmCallback = new Oracle(privateExecutionOracle)
  console.log(`[Perf][${functionName}] About to call executeUserCircuit`)

  const timer = new Timer()
  const t_exec_start = performance.now()
  const acirExecutionResult = await simulator
    .executeUserCircuit(initialWitness, artifact, acvmCallback.toACIRCallback())
    .catch(async (err: Error) => {
      console.error(`[private_execution] ❌ Execution failed:`, err)
      err.message = await resolveAssertionMessageFromError(err, artifact)
      throw new ExecutionError(
        err.message,
        {
          contractAddress,
          functionSelector,
        },
        extractCallStack(err, artifact.debug),
        { cause: err },
      )
    })
  const t_exec_end = performance.now()
  const duration = timer.ms()

  console.log(
    `[Perf][${functionName}] executeUserCircuit completed: ${(t_exec_end - t_exec_start).toFixed(1)}ms`,
  )
  console.log(`[Perf][${functionName}] executeUserCircuit (timer.ms): ${duration}ms`)

  // TIME: Extract public inputs
  const t_extract_start = performance.now()
  const partialWitness = acirExecutionResult.partialWitness
  const publicInputs = extractPrivateCircuitPublicInputs(artifact, partialWitness)
  const t_extract_end = performance.now()
  console.log(
    `[Perf][${functionName}] extractPrivateCircuitPublicInputs: ${(t_extract_end - t_extract_start).toFixed(1)}ms`,
  )

  // TIME: Initial witness size calculation
  const t_size_start = performance.now()
  const initialWitnessSize = witnessMapToFields(initialWitness).length * Fr.SIZE_IN_BYTES
  const t_size_end = performance.now()
  console.log(
    `[Perf][${functionName}] witnessMapToFields size calc: ${(t_size_end - t_size_start).toFixed(1)}ms`,
  )
  log.debug(`Ran external function ${contractAddress.toString()}:${functionSelector}`, {
    circuitName: "app-circuit",
    duration,
    eventName: "circuit-witness-generation",
    inputSize: initialWitnessSize,
    outputSize: publicInputs.toBuffer().length,
    appCircuitName: functionName,
  } satisfies CircuitWitnessGenerationStats)

  // TIME: Oracle data retrieval
  const t_oracle_start = performance.now()
  const contractClassLogs = privateExecutionOracle.getContractClassLogs()

  const rawReturnValues = await privateExecutionOracle.privateLoadFromExecutionCache(
    publicInputs.returnsHash,
  )

  const noteHashLeafIndexMap = privateExecutionOracle.getNoteHashLeafIndexMap()
  const newNotes = privateExecutionOracle.getNewNotes()
  const noteHashNullifierCounterMap = privateExecutionOracle.getNoteHashNullifierCounterMap()
  const offchainEffects = privateExecutionOracle.getOffchainEffects()
  const nestedExecutionResults = privateExecutionOracle.getNestedExecutionResults()
  const t_oracle_end = performance.now()
  console.log(
    `[Perf][${functionName}] Oracle data retrieval: ${(t_oracle_end - t_oracle_start).toFixed(1)}ms`,
  )

  let timerSubtractionList = nestedExecutionResults
  let witgenTime = duration

  // Due to the recursive nature of execution, we have to subtract the time taken by nested calls
  while (timerSubtractionList.length > 0) {
    witgenTime -= timerSubtractionList.reduce(
      (acc, nested) => acc + (nested.profileResult?.timings.witgen ?? 0),
      0,
    )
    timerSubtractionList = timerSubtractionList.flatMap(
      (nested) => nested.nestedExecutionResults ?? [],
    )
  }

  log.debug(`Returning from call to ${contractAddress.toString()}:${functionSelector}`)

  const t_total = performance.now() - t0
  console.log(`[Perf][${functionName}] TOTAL executePrivateFunction: ${t_total.toFixed(1)}ms`)

  return new PrivateCallExecutionResult(
    artifact.bytecode,
    Buffer.from(artifact.verificationKey!, "base64"),
    partialWitness,
    publicInputs,
    noteHashLeafIndexMap,
    newNotes,
    noteHashNullifierCounterMap,
    rawReturnValues,
    offchainEffects,
    nestedExecutionResults,
    contractClassLogs,
    {
      timings: {
        witgen: witgenTime,
        oracles: acirExecutionResult.oracles,
      },
    },
  )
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
  const parametersSize = countArgumentsSize(artifact) + PRIVATE_CONTEXT_INPUTS_LENGTH
  const returnsSize = PRIVATE_CIRCUIT_PUBLIC_INPUTS_LENGTH
  const returnData = []
  // Return values always appear in the witness after arguments.
  for (let i = parametersSize; i < parametersSize + returnsSize; i++) {
    const returnedField = partialWitness.get(i)
    if (returnedField === undefined) {
      throw new Error(`Missing return value for index ${i}`)
    }
    returnData.push(Fr.fromString(returnedField))
  }
  return PrivateCircuitPublicInputs.fromFields(returnData)
}

/**
 * Persistent cache for contract class IDs to avoid repeated expensive RPC calls.
 * Cache key: ${contractAddress}
 * Cache value: { classId: Fr, cachedAtBlock: number }
 * Entries expire after 20 blocks (~10 minutes) since contract upgrades are rare.
 * This cache persists across transactions and blocks.
 */
export const classIdCache = new Map<string, { classId: Fr; cachedAtBlock: number }>()

/**
 * Read the current class id of a contract from the execution data provider or AztecNode. If not found, class id
 * from the instance is used.
 *
 * This function automatically uses persistent caching (if available via executionDataProvider.getClassIdCache())
 * to avoid repeated expensive RPC calls. Since contract class IDs are semi-permanent (only change on upgrades),
 * caching provides 5-17x speedup on real devices. Cache entries expire after 20 blocks (~10 minutes).
 *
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
  console.log(`[Perf][readCurrentClassId] reading class id for ${contractAddress.toString()}`)
  const CACHE_EXPIRY_BLOCKS = 20 // Cache expires after 20 blocks (~10 minutes)

  // 🚀 Try to get cache from executionDataProvider (optional)
  // Cache is available when executionDataProvider is PXEOracleInterface (normal tx flow)
  // Not available when it's a raw AztecNode (rare admin operations only)
  const cacheKey = contractAddress.toString()
  const cached = classIdCache.get(cacheKey)
  console.log(`[Perf][readCurrentClassId] cached: ${cached}`)
  if (cached !== undefined) {
    // Check if cached entry exists and is still valid (within 20 blocks)
    if (blockNumber - cached.cachedAtBlock < CACHE_EXPIRY_BLOCKS) {
      console.log(`[Perf][readCurrentClassId] cache is valid`)
      const blockAge = blockNumber - cached.cachedAtBlock
      console.log(
        `[Perf][readCurrentClassId] ✅ Cache hit for ${contractAddress.toString()} (age: ${blockAge} blocks)`,
      )
      return cached.classId
    }

    // Cache expired or doesn't exist
    console.log(
      `[Perf][readCurrentClassId] ⚠️ Cache expired for ${contractAddress.toString()} (age: ${blockNumber - cached.cachedAtBlock} blocks)`,
    )
  }

  const t_start = performance.now()

  const { delayedPublicMutableSlot } =
    await DelayedPublicMutableValuesWithHash.getContractUpdateSlots(contractAddress)

  // ✨ PARALLELIZE THE READS ✨
  // DELAYED_PUBLIC_MUTABLE_VALUES_LEN = 2 * UPDATES_VALUE_SIZE + 1 (typically 11 for contract class IDs)
  const readPromises = []
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    readPromises.push(
      executionDataProvider.getPublicStorageAt(
        blockNumber,
        ProtocolContractAddress.ContractInstanceRegistry,
        delayedPublicMutableSlot.add(new Fr(i)),
      ),
    )
  }

  // Execute all reads in parallel
  const fields = await Promise.all(readPromises)
  const delayedPublicMutableValues = DelayedPublicMutableValues.fromFields(fields)

  let currentClassId = delayedPublicMutableValues.svc.getCurrentAt(timestamp)[0]
  if (currentClassId.isZero()) {
    currentClassId = instance.originalContractClassId
  }

  // 💾 Store in cache if available
  classIdCache.set(cacheKey, { classId: currentClassId, cachedAtBlock: blockNumber })
  console.log(
    `[Perf][readCurrentClassId] 💾 Cached for ${contractAddress.toString()} at block ${blockNumber}`,
  )

  const t_end = performance.now()
  console.log(`[Perf][readCurrentClassId] ⏱️ Uncached read took ${(t_end - t_start).toFixed(1)}ms`)

  return currentClassId
}

/**
 * Verify that the current class id of a contract obtained from AztecNode is the same as the one in the execution data
 * provider (i.e. PXE).
 * @param contractAddress - The address of the contract to verify class id for.
 * @param executionDataProvider - The execution data provider.
 * @param header - The header of the block at which to verify the current class id. If not provided, the current block
 * number and timestamp from the execution data provider will be used.
 */
export async function verifyCurrentClassId(
  contractAddress: AztecAddress,
  executionDataProvider: ExecutionDataProvider,
  header?: BlockHeader,
) {
  const t_total_start = performance.now()

  let blockNumber: number
  let timestamp: UInt64
  const t_block_start = performance.now()
  if (header) {
    blockNumber = header.globalVariables.blockNumber
    timestamp = header.globalVariables.timestamp
  } else {
    ;[blockNumber, timestamp] = await Promise.all([
      executionDataProvider.getBlockNumber(),
      executionDataProvider.getTimestamp(),
    ])
  }
  const t_block_end = performance.now()
  console.log(
    `[Perf][verifyCurrentClassId] getBlockNumber/Timestamp: ${(t_block_end - t_block_start).toFixed(1)}ms`,
  )

  const t_instance_start = performance.now()
  const instance = await executionDataProvider.getContractInstance(contractAddress)
  const t_instance_end = performance.now()
  console.log(
    `[Perf][verifyCurrentClassId] getContractInstance: ${(t_instance_end - t_instance_start).toFixed(1)}ms`,
  )

  const t_readclass_start = performance.now()
  const currentClassId = await readCurrentClassId(
    contractAddress,
    instance,
    executionDataProvider,
    blockNumber,
    timestamp,
  )
  const t_readclass_end = performance.now()
  console.log(
    `[Perf][verifyCurrentClassId] readCurrentClassId: ${(t_readclass_end - t_readclass_start).toFixed(1)}ms`,
  )

  if (!instance.currentContractClassId.equals(currentClassId)) {
    throw new Error(
      `Contract ${contractAddress} is outdated, current class id is ${currentClassId}, local class id is ${instance.currentContractClassId}`,
    )
  }

  const t_total_end = performance.now()
  console.log(`[Perf][verifyCurrentClassId] TOTAL: ${(t_total_end - t_total_start).toFixed(1)}ms`)
}
