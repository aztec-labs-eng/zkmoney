import { vkAsFieldsMegaHonk } from '@aztec/foundation/crypto';
import { Fr } from '@aztec/foundation/fields';
import { createLogger } from '@aztec/foundation/log';
import { pushTestData } from '@aztec/foundation/testing';
import { Timer } from '@aztec/foundation/timer';
import { getVKTreeRoot } from '@aztec/noir-protocol-circuits-types/vk-tree';
import { ProtocolContractsList } from '@aztec/protocol-contracts';
import { AztecAddress } from '@aztec/stdlib/aztec-address';
import type { PrivateKernelProver } from '@aztec/stdlib/interfaces/client';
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
} from '@aztec/stdlib/kernel';
import { ClientIvcProof, ClientIvcProofWithPublicInputs } from '@aztec/stdlib/proofs';
import {
  type PrivateCallExecutionResult,
  type PrivateExecutionResult,
  TxRequest,
  collectNoteHashLeafIndexMap,
  collectNoteHashNullifierCounterMap,
  getFinalMinRevertibleSideEffectCounter,
} from '@aztec/stdlib/tx';
import { VerificationKeyAsFields, VerificationKeyData, VkData } from '@aztec/stdlib/vks';

import { provingProgress } from '@aztec/foundation/proving-progress';
import { PrivateKernelResetPrivateInputsBuilder } from './hints/build_private_kernel_reset_private_inputs.js';
import type { PrivateKernelOracle } from './private_kernel_oracle.js';

const NULL_SIMULATE_OUTPUT: PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs> = {
  publicInputs: PrivateKernelCircuitPublicInputs.empty(),
  verificationKey: VerificationKeyData.empty(),
  outputWitness: new Map(),
  bytecode: Buffer.from([]),
};

export interface PrivateKernelExecutionProverConfig {
  simulate: boolean;
  skipFeeEnforcement: boolean;
  profileMode: 'gates' | 'execution-steps' | 'full' | 'none';
}

/**
 * The PrivateKernelExecutionProver class is responsible for taking a transaction request and sequencing the
 * the execution of the private functions within, sequenced with private kernel "glue" to check protocol rules.
 * The result can be a client IVC proof of the private transaction portion, or just a simulation that can e.g.
 * inform state tree updates.
 */
export class PrivateKernelExecutionProver {
  private log = createLogger('pxe:private-kernel-execution-prover');
  // Transaction-level cache to avoid duplicate DB reads
  private txCache = {
    contractArtifacts: new Map<string, any>(), // classId -> artifact
  };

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
    const addresses = new Set<string>();

    const collect = (exec: PrivateCallExecutionResult) => {
      addresses.add(exec.publicInputs.callContext.contractAddress.toString());
      for (const nested of exec.nestedExecutionResults) {
        collect(nested);
      }
    };

    collect(executionResult.entrypoint);
    return Array.from(addresses).map(addr => AztecAddress.fromString(addr));
  }

  /**
   * Prefetch UpdatedClassIdHints for all contract addresses in parallel.
   * Returns a map of promises that can be awaited when needed.
   * This avoids sequential ~1.5s node queries and reduces total time significantly.
   */
  private prefetchUpdatedClassIdHints(addresses: AztecAddress[]): Map<string, Promise<any>> {
    const cache = new Map<string, Promise<any>>();

    for (const address of addresses) {
      const key = address.toString();
      // Each contract gets its own Promise!
      cache.set(key, this.oracle.getUpdatedClassIdHints(address));
    }

    return cache; // ← Return immediately, no await!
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
      profileMode: 'none',
    },
  ): Promise<PrivateKernelExecutionProofOutput<PrivateKernelTailCircuitPublicInputs>> {
    const t0 = Date.now();
    console.log(`[Perf][Kernel] ======== proveWithKernels START ========`);

    // Clear transaction-level caches at start of each transaction
    this.txCache.contractArtifacts.clear();

    const skipProofGeneration = this.fakeProofs || simulate;
    const generateWitnesses = !skipProofGeneration || profileMode !== 'none';

    const timer = new Timer();

    const isPrivateOnlyTx = executionResult.publicFunctionCalldata.length === 0;

    // OPTIMIZATION: Prefetch all UpdatedClassIdHints in parallel
    const allContractAddresses = this.collectAllContractAddresses(executionResult);
    const updatedClassIdHintsCache = this.prefetchUpdatedClassIdHints(allContractAddresses);
    // console.log(`[Perf][Kernel] Prefetching UpdatedClassIdHints for ${allContractAddresses.length} contracts`);

    // Initialize an executionStack, beginning with the PrivateCallExecutionResult
    // of the entrypoint function of the tx.
    const executionStack = [executionResult.entrypoint];
    let firstIteration = true;

    let output = NULL_SIMULATE_OUTPUT;

    const executionSteps: PrivateExecutionStep[] = [];

    const noteHashLeafIndexMap = collectNoteHashLeafIndexMap(executionResult);
    const noteHashNullifierCounterMap = collectNoteHashNullifierCounterMap(executionResult);
    const validationRequestsSplitCounter = isPrivateOnlyTx
      ? 0
      : getFinalMinRevertibleSideEffectCounter(executionResult);

    while (executionStack.length) {
      if (!firstIteration) {
        let resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
          output,
          executionStack,
          noteHashNullifierCounterMap,
          validationRequestsSplitCounter,
        );
        while (resetBuilder.needsReset()) {
          const witgenTimer = new Timer();
          const privateInputs = await resetBuilder.build(this.oracle, noteHashLeafIndexMap);
          output = generateWitnesses
            ? await this.proofCreator.generateResetOutput(privateInputs)
            : await this.proofCreator.simulateReset(privateInputs);
          executionSteps.push({
            functionName: 'private_kernel_reset',
            bytecode: output.bytecode,
            witness: output.outputWitness,
            vk: output.verificationKey.keyAsBytes,
            timings: {
              witgen: witgenTimer.ms(),
            },
          });
          resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
            output,
            executionStack,
            noteHashNullifierCounterMap,
            validationRequestsSplitCounter,
          );
        }
      }

      const currentExecution = executionStack.pop()!;

      executionStack.push(...[...currentExecution.nestedExecutionResults].reverse());

      // OPTIMIZATION: Skip expensive DB lookup for debug names in production
      // This saves ~12.5 seconds per transaction!
      const shouldFetchDebugNames = process.env.NODE_ENV === 'development';
      const functionName = shouldFetchDebugNames
        ? await this.oracle.getDebugFunctionName(
            currentExecution.publicInputs.callContext.contractAddress,
            currentExecution.publicInputs.callContext.functionSelector,
          )
        : `${currentExecution.publicInputs.callContext.contractAddress}:${currentExecution.publicInputs.callContext.functionSelector}`;

      executionSteps.push({
        functionName: functionName!,
        bytecode: currentExecution.acir,
        witness: currentExecution.partialWitness,
        vk: currentExecution.vk,
        timings: {
          witgen: currentExecution.profileResult?.timings.witgen ?? 0,
          oracles: currentExecution.profileResult?.timings.oracles,
        },
      });

      const privateCallData = await this.createPrivateCallData(currentExecution, updatedClassIdHintsCache);

      if (firstIteration) {
        const witgenTimer = new Timer();

        const proofInput = new PrivateKernelInitCircuitPrivateInputs(
          txRequest,
          getVKTreeRoot(),
          ProtocolContractsList,
          privateCallData,
          isPrivateOnlyTx,
          executionResult.firstNullifier,
        );
        this.log.debug(
          `Calling private kernel init with isPrivateOnly ${isPrivateOnlyTx} and firstNullifierHint ${proofInput.firstNullifierHint}`,
        );

        pushTestData('private-kernel-inputs-init', proofInput);

        output = generateWitnesses
          ? await this.proofCreator.generateInitOutput(proofInput)
          : await this.proofCreator.simulateInit(proofInput);

        executionSteps.push({
          functionName: 'private_kernel_init',
          bytecode: output.bytecode,
          witness: output.outputWitness,
          vk: output.verificationKey.keyAsBytes,
          timings: {
            witgen: witgenTimer.ms(),
          },
        });
      } else {
        const witgenTimer = new Timer();
        const vkData = await this.getVkData(output.verificationKey);
        const previousKernelData = new PrivateKernelData(output.publicInputs, vkData);
        const proofInput = new PrivateKernelInnerCircuitPrivateInputs(previousKernelData, privateCallData);

        pushTestData('private-kernel-inputs-inner', proofInput);
        output = generateWitnesses
          ? await this.proofCreator.generateInnerOutput(proofInput)
          : await this.proofCreator.simulateInner(proofInput);

        executionSteps.push({
          functionName: 'private_kernel_inner',
          bytecode: output.bytecode,
          witness: output.outputWitness,
          vk: output.verificationKey.keyAsBytes,
          timings: {
            witgen: witgenTimer.ms(),
          },
        });
      }
      firstIteration = false;
    }

    // Reset.
    let resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
      output,
      [],
      noteHashNullifierCounterMap,
      validationRequestsSplitCounter,
    );
    while (resetBuilder.needsReset()) {
      const witgenTimer = new Timer();
      const privateInputs = await resetBuilder.build(this.oracle, noteHashLeafIndexMap);
      output = generateWitnesses
        ? await this.proofCreator.generateResetOutput(privateInputs)
        : await this.proofCreator.simulateReset(privateInputs);

      executionSteps.push({
        functionName: 'private_kernel_reset',
        bytecode: output.bytecode,
        witness: output.outputWitness,
        vk: output.verificationKey.keyAsBytes,
        timings: {
          witgen: witgenTimer.ms(),
        },
      });

      resetBuilder = new PrivateKernelResetPrivateInputsBuilder(
        output,
        [],
        noteHashNullifierCounterMap,
        validationRequestsSplitCounter,
      );
    }

    if (output.publicInputs.feePayer.isZero() && skipFeeEnforcement) {
      if (!skipProofGeneration) {
        throw new Error('Fee payment must be enforced when creating real proof.');
      }
      output.publicInputs.feePayer = new AztecAddress(Fr.MAX_FIELD_VALUE);
    }
    // Private tail.
    const vkData = await this.getVkData(output.verificationKey);
    const previousKernelData = new PrivateKernelData(output.publicInputs, vkData);

    this.log.debug(
      `Calling private kernel tail with hwm ${previousKernelData.publicInputs.minRevertibleSideEffectCounter}`,
    );

    // TODO: Enable padding once we better understand the final amounts to pad to.
    const paddedSideEffectAmounts = PaddedSideEffectAmounts.empty();

    // Use the aggregated includeByTimestamp set throughout the tx execution.
    // TODO: Call `computeTxIncludeByTimestamp` to round the value down and reduce precision, improving privacy.
    const includeByTimestampUpperBound = previousKernelData.publicInputs.includeByTimestamp;
    const anchorBlockTimestamp = previousKernelData.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp;
    if (includeByTimestampUpperBound <= anchorBlockTimestamp) {
      throw new Error(
        `Include-by timestamp must be greater than the anchor block timestamp. Anchor block timestamp: ${anchorBlockTimestamp}. Include-by timestamp: ${includeByTimestampUpperBound}.`,
      );
    }

    const privateInputs = new PrivateKernelTailCircuitPrivateInputs(
      previousKernelData,
      paddedSideEffectAmounts,
      includeByTimestampUpperBound,
    );

    const witgenTimer = new Timer();
    // console.log('[proveWithKernels] About to call simulateTail/generateTailOutput...');
    const tailOutput = generateWitnesses
      ? await this.proofCreator.generateTailOutput(privateInputs)
      : await this.proofCreator.simulateTail(privateInputs);
    // console.log('[proveWithKernels] simulateTail/generateTailOutput completed');

    // Inspect tailOutput for Uint8Arrays (including class instances!)
    const inspectTailOutput = (obj: any, path = 'tailOutput', depth = 0): void => {
      if (depth > 10) return; // Prevent infinite recursion
      if (obj === null || obj === undefined) return;
      if (obj instanceof Uint8Array) {
        console.log(`[FOUND Uint8Array in tailOutput] at ${path}: length=${obj.length}`);
        return;
      }
      if (Buffer.isBuffer(obj)) {
        console.log(`[FOUND Buffer in tailOutput] at ${path}: length=${obj.length}`);
        return;
      }
      if (Array.isArray(obj)) {
        obj.forEach((item, idx) => inspectTailOutput(item, `${path}[${idx}]`, depth + 1));
        return;
      }
      // Inspect ALL objects (including class instances), but skip primitive wrappers
      if (typeof obj === 'object' && !(obj instanceof Date) && !(obj instanceof RegExp)) {
        for (const key in obj) {
          try {
            inspectTailOutput(obj[key], `${path}.${key}`, depth + 1);
          } catch (e) {
            // Skip properties that throw on access
          }
        }
      }
    };
    // console.log('[proveWithKernels] Inspecting tailOutput for Uint8Arrays (DEEP)...');
    // // inspectTailOutput(tailOutput);
    // console.log('[proveWithKernels] Deep inspection complete');

    // console.log('[proveWithKernels] NOW inspecting tailOutput.publicInputs specifically...');
    // // inspectTailOutput(tailOutput.publicInputs, 'tailOutput.publicInputs');
    // console.log('[proveWithKernels] publicInputs inspection complete');

    // console.log('[proveWithKernels] Creating execution step for tail...');
    const executionStep = {
      functionName: 'private_kernel_tail',
      bytecode: tailOutput.bytecode,
      witness: tailOutput.outputWitness,
      vk: tailOutput.verificationKey.keyAsBytes,
      timings: {
        witgen: witgenTimer.ms(),
      },
    };
    // console.log('[proveWithKernels] Execution step object created, about to push...');
    executionSteps.push(executionStep);
    // console.log('[proveWithKernels] Execution step pushed to array');

    // // Check if tailOutput.publicInputs is still intact
    // console.log('[proveWithKernels] Checking if tailOutput.publicInputs is still intact...');
    // try {
    //   const testBuffer = tailOutput.publicInputs.toBuffer();
    //   console.log('[proveWithKernels] tailOutput.publicInputs.toBuffer() SUCCEEDED, length:', testBuffer.length);
    // } catch (err) {
    //   console.error('[proveWithKernels] tailOutput.publicInputs.toBuffer() FAILED:', (err as Error).message);
    //   throw err;
    // }

    // Hiding circuit is only executed if we are generating witnesses.
    // For simulation, we can end with the tail, since the hiding circuit will simply return the same tail output.
    // console.log('generateWitnesses: ', generateWitnesses);
    if (generateWitnesses) {
      const previousKernelVkData = await this.getVkData(tailOutput.verificationKey);

      const witgenTimer = new Timer();
      let hidingOutput: PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>;
      if (tailOutput.publicInputs.forPublic) {
        const privateInputs = new HidingKernelToPublicPrivateInputs(
          tailOutput.publicInputs.toPrivateToPublicKernelCircuitPublicInputs(),
          previousKernelVkData,
        );
        hidingOutput = await this.proofCreator.generateHidingToPublicOutput(privateInputs);
      } else {
        const privateInputs = new HidingKernelToRollupPrivateInputs(
          tailOutput.publicInputs.toPrivateToRollupKernelCircuitPublicInputs(),
          previousKernelVkData,
        );
        hidingOutput = await this.proofCreator.generateHidingToRollupOutput(privateInputs);
      }

      executionSteps.push({
        functionName: 'hiding_kernel',
        bytecode: hidingOutput.bytecode,
        witness: hidingOutput.outputWitness,
        vk: hidingOutput.verificationKey.keyAsBytes,
        timings: {
          witgen: witgenTimer.ms(),
        },
      });
    }

    console.log('profileMode: ', profileMode);
    if (profileMode == 'gates' || profileMode == 'full') {
      for (const entry of executionSteps) {
        const gateCountTimer = new Timer();
        const gateCount = await this.proofCreator.computeGateCountForCircuit(entry.bytecode, entry.functionName);
        entry.gateCount = gateCount;
        entry.timings.gateCount = gateCountTimer.ms();
      }
    }
    if (profileMode === 'gates') {
      for (const entry of executionSteps) {
        // These buffers are often a few megabytes in size - prevent accidentally serializing them if not requested.
        entry.bytecode = Buffer.from([]);
        entry.witness = new Map();
      }
    }

    if (generateWitnesses) {
      this.log.info(`Private kernel witness generation took ${timer.ms()}ms`);
    }

    let clientIvcProof: ClientIvcProof;
    // TODO(#7368) how do we 'bincode' encode these inputs?
    let provingTime;
    console.log('skipProofGeneration: ', skipProofGeneration);
    if (!skipProofGeneration) {
      // console.log('[proveWithKernels] About to call createClientIvcProof with', executionSteps.length, 'steps');

      provingProgress.emitStageComplete('witness-generation');
      provingProgress.emitStageStart('proving');

      // Inspect executionSteps before passing to createClientIvcProof
      const inspectSteps = (obj: any, path = 'executionSteps'): void => {
        if (obj === null || obj === undefined) return;
        if (obj instanceof Uint8Array) {
          // console.log(`[FOUND Uint8Array in executionSteps] at ${path}: length=${obj.length}`);
          return;
        }
        if (Array.isArray(obj)) {
          obj.forEach((item, idx) => inspectSteps(item, `${path}[${idx}]`));
          return;
        }
        if (typeof obj === 'object' && obj.constructor === Object) {
          for (const key in obj) {
            inspectSteps(obj[key], `${path}.${key}`);
          }
        }
      };
      // console.log('[proveWithKernels] Inspecting executionSteps for Uint8Arrays...');
      // inspectSteps(executionSteps);
      // console.log('[proveWithKernels] executionSteps inspection complete');

      const provingTimer = new Timer();
      // console.log('[proveWithKernels] Calling createClientIvcProof NOW...');
      const proofWithPublicInputs = await this.proofCreator.createClientIvcProof(executionSteps);
      // console.log('[proveWithKernels] createClientIvcProof completed');
      provingTime = provingTimer.ms();

      provingProgress.emitStageComplete('proving');

      // Validate public inputs match tail output before removing them
      this.ensurePublicInputsMatch(proofWithPublicInputs, tailOutput.publicInputs);

      // Remove public inputs to get ClientIvcProof for the return type
      clientIvcProof = proofWithPublicInputs.removePublicInputs();
      // console.log('[proveWithKernels] clientIvcProof created successfully (public inputs removed)');
    } else {
      clientIvcProof = ClientIvcProof.random();
    }

    const tTotal = Date.now();
    console.log(`[Perf][Kernel] ======== proveWithKernels COMPLETE: TOTAL ms=${tTotal - t0} ========`);

    return {
      publicInputs: tailOutput.publicInputs,
      executionSteps,
      clientIvcProof,
      timings: provingTime ? { proving: provingTime } : undefined,
    };
  }

  /**
   * Checks that the public inputs of the civc proof match the public inputs of the tail circuit.
   * This can only mismatch if there is a circuit / noir / bb bug.
   * @param civcProof - The civc proof with public inputs.
   * @param tailPublicInputs - The public inputs resulting from witness generation of the tail circuit.
   */
  private ensurePublicInputsMatch(
    civcProof: ClientIvcProofWithPublicInputs,
    tailPublicInputs: PrivateKernelTailCircuitPublicInputs,
  ) {
    const serializedCivcProofPublicInputs = civcProof.getPublicInputs();
    const serializedTailPublicInputs = tailPublicInputs.publicInputs().toFields();
    if (serializedCivcProofPublicInputs.length !== serializedTailPublicInputs.length) {
      throw new Error(
        `Public inputs length mismatch: ${serializedCivcProofPublicInputs.length} !== ${serializedTailPublicInputs.length}`,
      );
    }
    if (
      !serializedCivcProofPublicInputs.every((input: Fr, index: number) =>
        input.equals(serializedTailPublicInputs[index]),
      )
    ) {
      throw new Error(`Public inputs mismatch between kernel and civc proof`);
    }
  }

  private async getVkData(verificationKey: VerificationKeyData) {
    const previousVkMembershipWitness = await this.oracle.getVkMembershipWitness(verificationKey.keyAsFields);
    return new VkData(
      verificationKey,
      Number(previousVkMembershipWitness.leafIndex),
      previousVkMembershipWitness.siblingPath,
    );
  }

  private async createPrivateCallData(
    { publicInputs, vk: vkAsBuffer }: PrivateCallExecutionResult,
    updatedClassIdHintsCache: Map<string, Promise<any>>,
  ) {
    const { contractAddress, functionSelector } = publicInputs.callContext;

    const vkAsFields = await vkAsFieldsMegaHonk(vkAsBuffer);
    const vk = await VerificationKeyAsFields.fromKey(vkAsFields);

    const { currentContractClassId, publicKeys, saltedInitializationHash } =
      await this.oracle.getContractAddressPreimage(contractAddress);
    const functionLeafMembershipWitness = await this.oracle.getFunctionMembershipWitness(
      currentContractClassId,
      functionSelector,
    );

    const { artifactHash: contractClassArtifactHash, publicBytecodeCommitment: contractClassPublicBytecodeCommitment } =
      await this.oracle.getContractClassIdPreimage(currentContractClassId);

    // Await only the specific contract we need (truly parallel!)
    const updatedClassIdHintsPromise = updatedClassIdHintsCache.get(contractAddress.toString());
    if (!updatedClassIdHintsPromise) {
      throw new Error(
        `UpdatedClassIdHints not found in cache for ${contractAddress.toString()}. This should have been prefetched.`,
      );
    }
    const updatedClassIdHints = await updatedClassIdHintsPromise;

    return PrivateCallData.from({
      publicInputs,
      vk,
      verificationKeyHints: PrivateVerificationKeyHints.from({
        publicKeys,
        contractClassArtifactHash,
        contractClassPublicBytecodeCommitment,
        saltedInitializationHash,
        functionLeafMembershipWitness,
        updatedClassIdHints,
      }),
    });
  }
}
