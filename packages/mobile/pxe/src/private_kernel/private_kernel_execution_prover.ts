import { vkAsFieldsMegaHonk } from "@aztec/foundation/crypto"
import { Fr } from "@aztec/foundation/fields"
import { createLogger } from "@aztec/foundation/log"
import { pushTestData } from "@aztec/foundation/testing"
import { Timer } from "@aztec/foundation/timer"
import { getVKTreeRoot } from "@aztec/noir-protocol-circuits-types/vk-tree"
import {
  getProtocolContractLeafAndMembershipWitness,
  protocolContractTreeRoot,
} from "@aztec/protocol-contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeContractAddressFromInstance } from "@aztec/stdlib/contract"
import type { PrivateKernelProver } from "@aztec/stdlib/interfaces/client"
import {
  HidingKernelToPublicPrivateInputs,
  HidingKernelToRollupPrivateInputs,
  PaddedSideEffectAmounts,
  PrivateCallData,
  type PrivateExecutionStep,
  PrivateKernelCircuitPublicInputs,
  PrivateKernelData,
  type PrivateKernelExecutionProofOutput,
  PrivateKernelInitCircuitPrivateInputs,
  PrivateKernelInnerCircuitPrivateInputs,
  type PrivateKernelSimulateOutput,
  PrivateKernelTailCircuitPrivateInputs,
  type PrivateKernelTailCircuitPublicInputs,
  PrivateVerificationKeyHints,
  UpdatedClassIdHints,
} from "@aztec/stdlib/kernel"
import { ClientIvcProof } from "@aztec/stdlib/proofs"
import {
  type PrivateCallExecutionResult,
  type PrivateExecutionResult,
  TxRequest,
  collectNoteHashLeafIndexMap,
  collectNoteHashNullifierCounterMap,
  getFinalMinRevertibleSideEffectCounter,
} from "@aztec/stdlib/tx"
import { VerificationKeyAsFields, VerificationKeyData, VkData } from "@aztec/stdlib/vks"

import { PrivateKernelResetPrivateInputsBuilder } from "./hints/build_private_kernel_reset_private_inputs.js"
import type { PrivateKernelOracle } from "./private_kernel_oracle.js"

const NULL_SIMULATE_OUTPUT: PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs> = {
  publicInputs: PrivateKernelCircuitPublicInputs.empty(),
  verificationKey: VerificationKeyData.empty(),
  outputWitness: new Map(),
  bytecode: Buffer.from([]),
}

export interface PrivateKernelExecutionProverConfig {
  simulate: boolean
  skipFeeEnforcement: boolean
  profileMode: "gates" | "execution-steps" | "full" | "none"
}

/**
 * The PrivateKernelExecutionProver class is responsible for taking a transaction request and sequencing the
 * the execution of the private functions within, sequenced with private kernel "glue" to check protocol rules.
 * The result can be a client IVC proof of the private transaction portion, or just a simulation that can e.g.
 * inform state tree updates.
 */
export class PrivateKernelExecutionProver {
  private log = createLogger("pxe:private-kernel-execution-prover")
  // Transaction-level cache to avoid duplicate DB reads
  private txCache = {
    contractArtifacts: new Map<string, any>(), // classId -> artifact
  }

  constructor(
    private oracle: PrivateKernelOracle,
    private proofCreator: PrivateKernelProver,
    private fakeProofs = false,
  ) {}

  /**
   * Collect all unique contract addresses from an execution result tree.
   * This is used to prefetch UpdatedClassIdHints in parallel.
   */
  private collectAllContractAddresses(executionResult: PrivateExecutionResult): AztecAddress[] {
    const addresses = new Set<string>()

    const collect = (exec: PrivateCallExecutionResult) => {
      addresses.add(exec.publicInputs.callContext.contractAddress.toString())
      for (const nested of exec.nestedExecutionResults) {
        collect(nested)
      }
    }

    collect(executionResult.entrypoint)
    return Array.from(addresses).map((addr) => AztecAddress.fromString(addr))
  }

  /**
   * Prefetch UpdatedClassIdHints for all contract addresses in parallel.
   * This avoids sequential ~1.5s node queries and reduces total time from 7.5s to ~1.5s.
   */
  private async prefetchUpdatedClassIdHints(
    addresses: AztecAddress[],
  ): Promise<Map<string, UpdatedClassIdHints>> {
    const cache = new Map<string, UpdatedClassIdHints>()

    // Fetch all hints in parallel
    const promises = addresses.map(async (address) => {
      const key = address.toString()
      try {
        const hints = await this.oracle.getUpdatedClassIdHints(address)
        cache.set(key, hints)
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error(
          `[Perf][Kernel][prefetch] Failed to fetch hints for ${key.slice(0, 16)}:`,
          error,
        )
        throw error
      }
    })

    await Promise.all(promises)
    return cache
  }

  /**
   * Generate a proof for a given transaction request and execution result.
   * The function iterates through the nested executions in the execution result, creates private call data,
   * and generates a proof using the provided ProofCreator instance. It also maintains an index of new notes
   * created during the execution and returns them as a part of the KernelProverOutput.
   *
   * @param txRequest - The authenticated transaction request object.
   * @param executionResult - The execution result object containing nested executions and preimages.
   * @param profile - Set true to profile the gate count for each circuit
   * @returns A Promise that resolves to a KernelProverOutput object containing proof, public inputs, and output notes.
   */
  async proveWithKernels(
    txRequest: TxRequest,
    executionResult: PrivateExecutionResult,
    { simulate, skipFeeEnforcement, profileMode }: PrivateKernelExecutionProverConfig = {
      simulate: false,
      skipFeeEnforcement: false,
      profileMode: "none",
    },
  ): Promise<PrivateKernelExecutionProofOutput<PrivateKernelTailCircuitPublicInputs>> {
    const t0 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel] ======== proveWithKernels START ========`)
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel] config: simulate=${simulate}, skipFeeEnforcement=${skipFeeEnforcement}, profileMode=${profileMode}`,
    )

    // Clear transaction-level caches at start of each transaction
    this.txCache.contractArtifacts.clear()

    // Reset SchemaFix metrics at start of transaction
    try {
      // Dynamic import to avoid circular dependency - wallet-mobile is a sibling package
      const schemaFixModule = (globalThis as any).__schemaFixModule
      if (schemaFixModule?.resetSchemaFixMetrics) {
        schemaFixModule.resetSchemaFixMetrics()
      }
    } catch {
      // SchemaFix not available (e.g., in tests)
    }

    // eslint-disable-next-line no-console
    console.log("proveWithKernels called")
    // eslint-disable-next-line no-console
    console.log("simulate", simulate)
    const skipProofGeneration = this.fakeProofs || simulate
    // eslint-disable-next-line no-console
    console.log("skipProofGeneration", skipProofGeneration)
    // eslint-disable-next-line no-console
    console.log("profileMode", profileMode)
    const generateWitnesses = !skipProofGeneration || profileMode !== "none"
    // eslint-disable-next-line no-console
    console.log("generateWitnesses", generateWitnesses)

    const timer = new Timer()

    const isPrivateOnlyTx = executionResult.publicFunctionCalldata.length === 0

    // Initialize an executionStack, beginning with the PrivateCallExecutionResult
    // of the entrypoint function of the tx.
    const executionStack = [executionResult.entrypoint]
    let firstIteration = true

    let output = NULL_SIMULATE_OUTPUT

    const executionSteps: PrivateExecutionStep[] = []

    const noteHashLeafIndexMap = collectNoteHashLeafIndexMap(executionResult)
    const noteHashNullifierCounterMap = collectNoteHashNullifierCounterMap(executionResult)
    const validationRequestsSplitCounter = isPrivateOnlyTx
      ? 0
      : getFinalMinRevertibleSideEffectCounter(executionResult)

    // OPTIMIZATION: Prefetch all UpdatedClassIdHints in parallel
    // This saves ~6 seconds by parallelizing node queries instead of sequential
    const prefetchStart = Date.now()
    const allContractAddresses = this.collectAllContractAddresses(executionResult)
    const updatedClassIdHintsCache = await this.prefetchUpdatedClassIdHints(allContractAddresses)
    const prefetchEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel][prefetch] Prefetched ${allContractAddresses.length} UpdatedClassIdHints in ${prefetchEnd - prefetchStart}ms`,
    )

    while (executionStack.length) {
      const loopIterationStart = Date.now()
      // eslint-disable-next-line no-console
      console.log(
        `[Perf][Kernel][loop] === Loop iteration start, stack size=${executionStack.length} ===`,
      )

      if (!firstIteration) {
        const resetBlockStart = Date.now()
        let resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
          output,
          executionStack,
          noteHashNullifierCounterMap,
          validationRequestsSplitCounter,
        )
        const resetBuilderCreated = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] PrivateKernelResetPrivateInputsBuilder constructor ms=${resetBuilderCreated - resetBlockStart}`,
        )

        while (resetBuilder.needsReset()) {
          const witgenTimer = new Timer()
          const buildT0 = Date.now()
          const privateInputs = await resetBuilder.build(this.oracle, noteHashLeafIndexMap)
          const buildT1 = Date.now()
          // eslint-disable-next-line no-console
          console.log(`[Perf][Kernel][prep] step=resetBuilder.build ms=${buildT1 - buildT0}`)
          output = generateWitnesses
            ? await this.proofCreator.generateResetOutput(privateInputs)
            : await this.proofCreator.simulateReset(privateInputs)
          executionSteps.push({
            functionName: "private_kernel_reset",
            bytecode: output.bytecode,
            witness: output.outputWitness,
            vk: output.verificationKey.keyAsBytes,
            timings: {
              witgen: witgenTimer.ms(),
            },
          })
          resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
            output,
            executionStack,
            noteHashNullifierCounterMap,
            validationRequestsSplitCounter,
          )
        }
        const resetBlockEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] Reset block total ms=${resetBlockEnd - resetBlockStart}`)
      }

      const popStart = Date.now()
      const currentExecution = executionStack.pop()!
      const popEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] executionStack.pop ms=${popEnd - popStart}`)

      const pushStart = Date.now()
      executionStack.push(...[...currentExecution.nestedExecutionResults].reverse())
      const pushEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(
        `[Perf][Kernel][loop] executionStack.push (${currentExecution.nestedExecutionResults.length} nested) ms=${pushEnd - pushStart}`,
      )

      const debugNameStart = Date.now()
      // OPTIMIZATION: Skip expensive DB lookup for debug names in production
      // This saves ~12.5 seconds per transaction!
      // Use NODE_ENV to determine if we should fetch debug names
      const shouldFetchDebugNames = process.env.NODE_ENV === "development"
      const functionName = shouldFetchDebugNames
        ? await this.oracle.getDebugFunctionName(
            currentExecution.publicInputs.callContext.contractAddress,
            currentExecution.publicInputs.callContext.functionSelector,
          )
        : `${currentExecution.publicInputs.callContext.contractAddress}:${currentExecution.publicInputs.callContext.functionSelector}`
      const debugNameEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] getDebugFunctionName ms=${debugNameEnd - debugNameStart}`)

      const pushStepStart = Date.now()
      executionSteps.push({
        functionName: functionName!,
        bytecode: currentExecution.acir,
        witness: currentExecution.partialWitness,
        vk: currentExecution.vk,
        timings: {
          witgen: currentExecution.profileResult?.timings.witgen ?? 0,
          oracles: currentExecution.profileResult?.timings.oracles,
        },
      })
      const pushStepEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] executionSteps.push ms=${pushStepEnd - pushStepStart}`)

      const prepT0 = Date.now()
      const privateCallData = await this.createPrivateCallData(
        currentExecution,
        updatedClassIdHintsCache,
      )
      const prepT1 = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][prep] TOTAL createPrivateCallData ms=${prepT1 - prepT0}`)

      const beforeKernelStart = Date.now()
      // eslint-disable-next-line no-console
      console.log(
        `[Perf][Kernel][loop] Gap after createPrivateCallData ms=${beforeKernelStart - prepT1}`,
      )

      if (firstIteration) {
        const initBlockStart = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] === Starting INIT kernel ===`)
        const witgenTimer = new Timer()

        const inputConstructStart = Date.now()
        const proofInput = new PrivateKernelInitCircuitPrivateInputs(
          txRequest,
          getVKTreeRoot(),
          protocolContractTreeRoot,
          privateCallData,
          isPrivateOnlyTx,
          executionResult.firstNullifier,
        )
        const inputConstructEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] PrivateKernelInitCircuitPrivateInputs constructor ms=${inputConstructEnd - inputConstructStart}`,
        )

        this.log.debug(
          `Calling private kernel init with isPrivateOnly ${isPrivateOnlyTx} and firstNullifierHint ${proofInput.firstNullifierHint}`,
        )

        const pushTestStart = Date.now()
        pushTestData("private-kernel-inputs-init", proofInput)
        const pushTestEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] pushTestData ms=${pushTestEnd - pushTestStart}`)

        const generateStart = Date.now()
        output = generateWitnesses
          ? await this.proofCreator.generateInitOutput(proofInput)
          : await this.proofCreator.simulateInit(proofInput)
        const generateEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] generateInitOutput ms=${generateEnd - generateStart}`)

        executionSteps.push({
          functionName: "private_kernel_init",
          bytecode: output.bytecode,
          witness: output.outputWitness,
          vk: output.verificationKey.keyAsBytes,
          timings: {
            witgen: witgenTimer.ms(),
          },
        })
        const initBlockEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] INIT kernel total ms=${initBlockEnd - initBlockStart}`)
      } else {
        const innerBlockStart = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] === Starting INNER kernel ===`)
        const witgenTimer = new Timer()
        const vkDataT0 = Date.now()
        const vkData = await this.getVkData(output.verificationKey)
        const vkDataT1 = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][prep] TOTAL getVkData ms=${vkDataT1 - vkDataT0}`)

        const kernelDataStart = Date.now()
        const previousKernelData = new PrivateKernelData(output.publicInputs, vkData)
        const kernelDataEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] PrivateKernelData constructor ms=${kernelDataEnd - kernelDataStart}`,
        )

        const inputConstructStart = Date.now()
        const proofInput = new PrivateKernelInnerCircuitPrivateInputs(
          previousKernelData,
          privateCallData,
        )
        const inputConstructEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] PrivateKernelInnerCircuitPrivateInputs constructor ms=${inputConstructEnd - inputConstructStart}`,
        )

        const pushTestStart = Date.now()
        pushTestData("private-kernel-inputs-inner", proofInput)
        const pushTestEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] pushTestData ms=${pushTestEnd - pushTestStart}`)

        const generateStart = Date.now()
        output = generateWitnesses
          ? await this.proofCreator.generateInnerOutput(proofInput)
          : await this.proofCreator.simulateInner(proofInput)
        const generateEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] generateInnerOutput ms=${generateEnd - generateStart}`)

        executionSteps.push({
          functionName: "private_kernel_inner",
          bytecode: output.bytecode,
          witness: output.outputWitness,
          vk: output.verificationKey.keyAsBytes,
          timings: {
            witgen: witgenTimer.ms(),
          },
        })
        const innerBlockEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(`[Perf][Kernel][loop] INNER kernel total ms=${innerBlockEnd - innerBlockStart}`)
      }
      firstIteration = false

      const loopIterationEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(
        `[Perf][Kernel][loop] === Loop iteration END, total ms=${loopIterationEnd - loopIterationStart} ===\n`,
      )
    }

    // Reset.
    const finalResetBlockStart = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][loop] === Starting FINAL RESET phase ===`)

    let resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
      output,
      [],
      noteHashNullifierCounterMap,
      validationRequestsSplitCounter,
    )
    while (resetBuilder.needsReset()) {
      const witgenTimer = new Timer()
      const buildT0 = Date.now()
      const privateInputs = await resetBuilder.build(this.oracle, noteHashLeafIndexMap)
      const buildT1 = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][prep] step=resetBuilder.build ms=${buildT1 - buildT0}`)

      const generateStart = Date.now()
      output = generateWitnesses
        ? await this.proofCreator.generateResetOutput(privateInputs)
        : await this.proofCreator.simulateReset(privateInputs)
      const generateEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] generateResetOutput ms=${generateEnd - generateStart}`)

      executionSteps.push({
        functionName: "private_kernel_reset",
        bytecode: output.bytecode,
        witness: output.outputWitness,
        vk: output.verificationKey.keyAsBytes,
        timings: {
          witgen: witgenTimer.ms(),
        },
      })

      resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
        output,
        [],
        noteHashNullifierCounterMap,
        validationRequestsSplitCounter,
      )
    }
    const finalResetBlockEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel][loop] FINAL RESET phase total ms=${finalResetBlockEnd - finalResetBlockStart}`,
    )

    if (output.publicInputs.feePayer.isZero() && skipFeeEnforcement) {
      if (!skipProofGeneration) {
        throw new Error("Fee payment must be enforced when creating real proof.")
      }
      output.publicInputs.feePayer = new AztecAddress(Fr.MAX_FIELD_VALUE)
    }
    // Private tail.
    const tailBlockStart = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][loop] === Starting TAIL phase ===`)

    const tailVkDataT0 = Date.now()
    const vkData = await this.getVkData(output.verificationKey)
    const tailVkDataT1 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] TOTAL getVkData (tail) ms=${tailVkDataT1 - tailVkDataT0}`)

    const kernelDataStart = Date.now()
    const previousKernelData = new PrivateKernelData(output.publicInputs, vkData)
    const kernelDataEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel][loop] PrivateKernelData constructor ms=${kernelDataEnd - kernelDataStart}`,
    )

    this.log.debug(
      `Calling private kernel tail with hwm ${previousKernelData.publicInputs.minRevertibleSideEffectCounter}`,
    )

    // TODO: Enable padding once we better understand the final amounts to pad to.
    const paddedSideEffectAmounts = PaddedSideEffectAmounts.empty()

    // Use the aggregated includeByTimestamp set throughout the tx execution.
    // TODO: Call `computeTxIncludeByTimestamp` to round the value down and reduce precision, improving privacy.
    const includeByTimestampUpperBound = previousKernelData.publicInputs.includeByTimestamp
    const blockTimestamp =
      previousKernelData.publicInputs.constants.historicalHeader.globalVariables.timestamp
    if (includeByTimestampUpperBound <= blockTimestamp) {
      throw new Error(
        `Include-by timestamp must be greater than the historical block timestamp. Block timestamp: ${blockTimestamp}. Include-by timestamp: ${includeByTimestampUpperBound}.`,
      )
    }

    const inputConstructStart = Date.now()
    const privateInputs = new PrivateKernelTailCircuitPrivateInputs(
      previousKernelData,
      paddedSideEffectAmounts,
      includeByTimestampUpperBound,
    )
    const inputConstructEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel][loop] PrivateKernelTailCircuitPrivateInputs constructor ms=${inputConstructEnd - inputConstructStart}`,
    )

    const pushTestStart = Date.now()
    pushTestData("private-kernel-inputs-ordering", privateInputs)
    const pushTestEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][loop] pushTestData ms=${pushTestEnd - pushTestStart}`)

    const witgenTimer = new Timer()
    const generateStart = Date.now()
    const tailOutput = generateWitnesses
      ? await this.proofCreator.generateTailOutput(privateInputs)
      : await this.proofCreator.simulateTail(privateInputs)
    const generateEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][loop] generateTailOutput ms=${generateEnd - generateStart}`)

    executionSteps.push({
      functionName: "private_kernel_tail",
      bytecode: tailOutput.bytecode,
      witness: tailOutput.outputWitness,
      vk: tailOutput.verificationKey.keyAsBytes,
      timings: {
        witgen: witgenTimer.ms(),
      },
    })
    const tailBlockEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][loop] TAIL phase total ms=${tailBlockEnd - tailBlockStart}`)

    // Hiding circuit is only executed if we are generating witnesses.
    // For simulation, we can end with the tail, since the hiding circuit will simply return the same tail output.
    if (generateWitnesses) {
      const hidingBlockStart = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] === Starting HIDING phase ===`)

      const hidingVkDataT0 = Date.now()
      const previousKernelVkData = await this.getVkData(tailOutput.verificationKey)
      const hidingVkDataT1 = Date.now()
      // eslint-disable-next-line no-console
      console.log(
        `[Perf][Kernel][prep] TOTAL getVkData (hiding) ms=${hidingVkDataT1 - hidingVkDataT0}`,
      )

      const witgenTimer = new Timer()
      let hidingOutput: PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>
      const inputConstructStart = Date.now()
      if (tailOutput.publicInputs.forPublic) {
        const privateInputs = new HidingKernelToPublicPrivateInputs(
          tailOutput.publicInputs.toPrivateToPublicKernelCircuitPublicInputs(),
          previousKernelVkData,
        )
        const inputConstructEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] HidingKernelToPublicPrivateInputs constructor ms=${inputConstructEnd - inputConstructStart}`,
        )

        const generateStart = Date.now()
        hidingOutput = await this.proofCreator.generateHidingToPublicOutput(privateInputs)
        const generateEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] generateHidingToPublicOutput ms=${generateEnd - generateStart}`,
        )
      } else {
        const privateInputs = new HidingKernelToRollupPrivateInputs(
          tailOutput.publicInputs.toPrivateToRollupKernelCircuitPublicInputs(),
          previousKernelVkData,
        )
        const inputConstructEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] HidingKernelToRollupPrivateInputs constructor ms=${inputConstructEnd - inputConstructStart}`,
        )

        const generateStart = Date.now()
        hidingOutput = await this.proofCreator.generateHidingToRollupOutput(privateInputs)
        const generateEnd = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][Kernel][loop] generateHidingToRollupOutput ms=${generateEnd - generateStart}`,
        )
      }

      executionSteps.push({
        functionName: "hiding_kernel",
        bytecode: hidingOutput.bytecode,
        witness: hidingOutput.outputWitness,
        vk: hidingOutput.verificationKey.keyAsBytes,
        timings: {
          witgen: witgenTimer.ms(),
        },
      })
      const hidingBlockEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel][loop] HIDING phase total ms=${hidingBlockEnd - hidingBlockStart}`)
    }

    if (profileMode == "gates" || profileMode == "full") {
      for (const entry of executionSteps) {
        const gateCountTimer = new Timer()
        const gateCount = await this.proofCreator.computeGateCountForCircuit(
          entry.bytecode,
          entry.functionName,
        )
        entry.gateCount = gateCount
        entry.timings.gateCount = gateCountTimer.ms()
      }
    }
    if (profileMode === "gates") {
      for (const entry of executionSteps) {
        // These buffers are often a few megabytes in size - prevent accidentally serializing them if not requested.
        entry.bytecode = Buffer.from([])
        entry.witness = new Map()
      }
    }

    if (generateWitnesses) {
      this.log.info(`Private kernel witness generation took ${timer.ms()}ms`)

      // Log SchemaFix overhead
      try {
        const schemaFixModule = (globalThis as any).__schemaFixModule
        if (schemaFixModule?.getSchemaFixMetrics) {
          const schemaMetrics = schemaFixModule.getSchemaFixMetrics()
          // eslint-disable-next-line no-console
          console.log(
            `[Perf][SchemaFix] TOTAL overhead: ${Math.round(schemaMetrics.totalMs)}ms across ${schemaMetrics.totalCalls} calls (${schemaMetrics.cleaned} cleaned)`,
          )
          // eslint-disable-next-line no-console
          console.log(
            `[Perf][SchemaFix] Breakdown: parse=${Math.round(schemaMetrics.parseMs)}ms (${schemaMetrics.parseCalls} calls), parseAsync=${Math.round(schemaMetrics.parseAsyncMs)}ms (${schemaMetrics.parseAsyncCalls} calls)`,
          )
        }
      } catch {
        // SchemaFix not available
      }
    }

    let clientIvcProof: ClientIvcProof
    // TODO(#7368) how do we 'bincode' encode these inputs?
    let provingTime
    if (!skipProofGeneration) {
      const provingTimer = new Timer()
      const tProofStart = Date.now()
      // eslint-disable-next-line no-console
      console.log("[Perf][Kernel] === Starting PROOF GENERATION phase ===")
      clientIvcProof = await this.proofCreator.createClientIvcProof(executionSteps)
      provingTime = provingTimer.ms()
      const tProofEnd = Date.now()
      // eslint-disable-next-line no-console
      console.log(`[Perf][Kernel] createClientIvcProof TOTAL ms=${tProofEnd - tProofStart}`)
    } else {
      // eslint-disable-next-line no-console
      console.log("calling ClientIvcProof.random")
      clientIvcProof = ClientIvcProof.random()
    }

    const tTotal = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel] ======== proveWithKernels COMPLETE: TOTAL ms=${tTotal - t0} ========`,
    )

    // eslint-disable-next-line no-console
    console.log("returning PrivateKernelExecutionProofOutput")
    return {
      publicInputs: tailOutput.publicInputs,
      executionSteps,
      clientIvcProof,
      timings: provingTime ? { proving: provingTime } : undefined,
    }
  }

  private async getVkData(verificationKey: VerificationKeyData) {
    const t0 = Date.now()
    const previousVkMembershipWitness = await this.oracle.getVkMembershipWitness(
      verificationKey.keyAsFields,
    )
    const t1 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=getVkMembershipWitness ms=${t1 - t0}`)
    return new VkData(
      verificationKey,
      Number(previousVkMembershipWitness.leafIndex),
      previousVkMembershipWitness.siblingPath,
    )
  }

  private async createPrivateCallData(
    { publicInputs, vk: vkAsBuffer }: PrivateCallExecutionResult,
    updatedClassIdHintsCache: Map<string, UpdatedClassIdHints>,
  ) {
    const { contractAddress, functionSelector } = publicInputs.callContext

    const t0 = Date.now()
    const vkAsFields = await vkAsFieldsMegaHonk(vkAsBuffer)
    const t1 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=vkAsFieldsMegaHonk ms=${t1 - t0}`)

    const t1b = Date.now()
    const vk = await VerificationKeyAsFields.fromKey(vkAsFields)
    const t1c = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=VerificationKeyAsFields.fromKey ms=${t1c - t1b}`)

    const t2 = Date.now()
    const { currentContractClassId, publicKeys, saltedInitializationHash } =
      await this.oracle.getContractAddressPreimage(contractAddress)
    const t3 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=getContractAddressPreimage ms=${t3 - t2}`)

    const t4 = Date.now()
    const functionLeafMembershipWitness = await this.oracle.getFunctionMembershipWitness(
      currentContractClassId,
      functionSelector,
    )

    const t5 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=getFunctionMembershipWitness ms=${t5 - t4}`)

    const t5b = Date.now()
    const {
      artifactHash: contractClassArtifactHash,
      publicBytecodeCommitment: contractClassPublicBytecodeCommitment,
    } = await this.oracle.getContractClassIdPreimage(currentContractClassId)
    const t5c = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=getContractClassIdPreimage ms=${t5c - t5b}`)

    // This will be the address computed in the kernel by the executed class. We need to provide non membership of it in the protocol contract tree.
    // This would only be equal to contractAddress if the currentClassId is equal to the original class id (no update happened).
    const t5d = Date.now()
    const computedAddress = await computeContractAddressFromInstance({
      originalContractClassId: currentContractClassId,
      saltedInitializationHash,
      publicKeys,
    })
    const t5e = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=computeContractAddressFromInstance ms=${t5e - t5d}`)

    const t6 = Date.now()
    const { lowLeaf: protocolContractLeaf, witness: protocolContractMembershipWitness } =
      await getProtocolContractLeafAndMembershipWitness(contractAddress, computedAddress)
    const t7 = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Kernel][prep] step=getProtocolContractLeafAndMembershipWitness ms=${t7 - t6}`,
    )

    const t7b = Date.now()
    // Use prefetched cache instead of fetching from oracle (parallelized earlier)
    const updatedClassIdHints = updatedClassIdHintsCache.get(contractAddress.toString())
    if (!updatedClassIdHints) {
      throw new Error(
        `UpdatedClassIdHints not found in cache for ${contractAddress.toString()}. This should have been prefetched.`,
      )
    }
    const t7c = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=getUpdatedClassIdHints (cached) ms=${t7c - t7b}`)

    const t8 = Date.now()
    const t8a = Date.now()
    const verificationKeyHints = PrivateVerificationKeyHints.from({
      publicKeys,
      contractClassArtifactHash,
      contractClassPublicBytecodeCommitment,
      saltedInitializationHash,
      functionLeafMembershipWitness,
      protocolContractMembershipWitness,
      protocolContractLeaf,
      updatedClassIdHints,
    })
    const t8b = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=PrivateVerificationKeyHints.from ms=${t8b - t8a}`)

    const t8c = Date.now()
    const privateCallData = PrivateCallData.from({
      publicInputs,
      vk,
      verificationKeyHints,
    })
    const t9 = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=PrivateCallData.from ms=${t9 - t8c}`)
    // eslint-disable-next-line no-console
    console.log(`[Perf][Kernel][prep] step=TOTAL_object_construction ms=${t9 - t8}`)

    return privateCallData
  }

  // private async createPrivateCallData(
  //   { publicInputs, vk: vkAsBuffer }: PrivateCallExecutionResult,
  //   updatedClassIdHintsCache: Map<string, UpdatedClassIdHints>,
  // ) {
  //   const { contractAddress, functionSelector } = publicInputs.callContext
  //   const t0 = Date.now()

  //   // ========================================
  //   // CRITICAL: Start address lookup FIRST (blocks everything else)
  //   // ========================================
  //   const addressPreimagePromise = this.oracle.getContractAddressPreimage(contractAddress)

  //   // Start VK processing immediately (independent, can run in parallel)
  //   const vkPromise = vkAsFieldsMegaHonk(vkAsBuffer)

  //   // Wait for address (needed for witness generation)
  //   const { currentContractClassId, publicKeys, saltedInitializationHash } =
  //     await addressPreimagePromise

  //   const t1 = Date.now()
  //   console.log(`[Perf][Kernel][prep] step=getContractAddressPreimage ms=${t1 - t0}`)

  //   // ========================================
  //   // CRITICAL: Start witness IMMEDIATELY (longest operation)
  //   // ========================================
  //   const functionWitnessPromise = this.oracle.getFunctionMembershipWitness(
  //     currentContractClassId,
  //     functionSelector,
  //   )

  //   // Also start class ID preimage (needs same classId)
  //   const classIdPreimagePromise = this.oracle.getContractClassIdPreimage(currentContractClassId)

  //   const t2 = Date.now()
  //   console.log(`[Perf][Kernel][prep] started_witness_and_classid ms=${t2 - t1}`)

  //   // ========================================
  //   // Do quick synchronous work while witness builds
  //   // ========================================
  //   const computedAddress = await computeContractAddressFromInstance({
  //     originalContractClassId: currentContractClassId,
  //     saltedInitializationHash,
  //     publicKeys,
  //   })

  //   const { lowLeaf: protocolContractLeaf, witness: protocolContractMembershipWitness } =
  //     await getProtocolContractLeafAndMembershipWitness(contractAddress, computedAddress)

  //   const updatedClassIdHints = updatedClassIdHintsCache.get(contractAddress.toString())
  //   if (!updatedClassIdHints) {
  //     throw new Error(`UpdatedClassIdHints not found in cache`)
  //   }

  //   const t3 = Date.now()
  //   console.log(`[Perf][Kernel][prep] step=quick_sync_work ms=${t3 - t2}`)

  //   // ========================================
  //   // Finish VK processing (should be done by now)
  //   // ========================================
  //   const vkAsFields = await vkPromise
  //   const t4 = Date.now()
  //   console.log(`[Perf][Kernel][prep] step=vkAsFieldsMegaHonk ms=${t4 - t0} (started at t0)`)

  //   const vk = await VerificationKeyAsFields.fromKey(vkAsFields)
  //   const t5 = Date.now()
  //   console.log(`[Perf][Kernel][prep] step=VerificationKeyAsFields.fromKey ms=${t5 - t4}`)

  //   // ========================================
  //   // Wait for long operations to complete
  //   // ========================================
  //   const [functionLeafMembershipWitness, classIdPreimage] = await Promise.all([
  //     functionWitnessPromise,
  //     classIdPreimagePromise,
  //   ])

  //   const {
  //     artifactHash: contractClassArtifactHash,
  //     publicBytecodeCommitment: contractClassPublicBytecodeCommitment,
  //   } = classIdPreimage

  //   const t6 = Date.now()
  //   console.log(`[Perf][Kernel][prep] step=await_witness_and_classid ms=${t6 - t2} (started at t2)`)
  //   console.log(`[Perf][Kernel][prep] TOTAL_createPrivateCallData ms=${t6 - t0}`)

  //   // ========================================
  //   // Build final objects
  //   // ========================================
  //   const verificationKeyHints = PrivateVerificationKeyHints.from({
  //     publicKeys,
  //     contractClassArtifactHash,
  //     contractClassPublicBytecodeCommitment,
  //     saltedInitializationHash,
  //     functionLeafMembershipWitness,
  //     protocolContractMembershipWitness,
  //     protocolContractLeaf,
  //     updatedClassIdHints,
  //   })

  //   return PrivateCallData.from({
  //     publicInputs,
  //     vk,
  //     verificationKeyHints,
  //   })
  // }
}
