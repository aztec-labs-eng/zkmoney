import { createLogger, type Logger } from '@aztec/foundation/log';
import type { CircuitSimulator } from '@aztec/simulator/client';
import type {
  HidingKernelToPublicPrivateInputs,
  HidingKernelToRollupPrivateInputs,
  PrivateExecutionStep,
  PrivateKernelCircuitPublicInputs,
  PrivateKernelInit2CircuitPrivateInputs,
  PrivateKernelInit3CircuitPrivateInputs,
  PrivateKernelInitCircuitPrivateInputs,
  PrivateKernelInner2CircuitPrivateInputs,
  PrivateKernelInner3CircuitPrivateInputs,
  PrivateKernelInnerCircuitPrivateInputs,
  PrivateKernelResetCircuitPrivateInputs,
  PrivateKernelSimulateOutput,
  PrivateKernelTailCircuitPrivateInputs,
  PrivateKernelTailCircuitPublicInputs,
} from '@aztec/stdlib/kernel';
import type { PrivateKernelProver } from '@aztec/stdlib/interfaces/client';
import { ChonkProofWithPublicInputs } from '@aztec/stdlib/proofs';
import { Encoder } from 'msgpackr';
import { ungzip } from 'pako';

import { BundleArtifactProvider } from '@aztec/noir-protocol-circuits-types/client/bundle';
import {
  getPrivateKernelResetArtifactName,
  updateResetCircuitSampleInputs,
} from '@aztec/noir-protocol-circuits-types/client';

// Import from bb-rn.js
// @ts-ignore
import { BarretenbergApiNative, Crs, GrumpkinCrs, type ProgressCallback } from '@aztec/bb.js';
import {
  mapProtocolArtifactNameToCircuitName,
  type ArtifactProvider,
  type ClientProtocolArtifact,
} from '@aztec/noir-protocol-circuits-types/types';

import type { Abi, WitnessMap } from '@aztec/noir-types';
import type { NoirCompiledCircuitWithName } from '@aztec/stdlib/noir';

// Import internalized conversion functions (async, optimized for RN)
import {
  convertHidingKernelPublicInputsToWitnessMapWithAbi,
  convertHidingKernelToRollupInputsToWitnessMapWithAbi,
  convertPrivateKernelInit2InputsToWitnessMapWithAbi,
  convertPrivateKernelInit2OutputsFromWitnessMapWithAbi,
  convertPrivateKernelInit3InputsToWitnessMapWithAbi,
  convertPrivateKernelInit3OutputsFromWitnessMapWithAbi,
  convertPrivateKernelInitInputsToWitnessMapWithAbi,
  convertPrivateKernelInitOutputsFromWitnessMapWithAbi,
  convertPrivateKernelInner2InputsToWitnessMapWithAbi,
  convertPrivateKernelInner2OutputsFromWitnessMapWithAbi,
  convertPrivateKernelInner3InputsToWitnessMapWithAbi,
  convertPrivateKernelInner3OutputsFromWitnessMapWithAbi,
  convertPrivateKernelInnerInputsToWitnessMapWithAbi,
  convertPrivateKernelInnerOutputsFromWitnessMapWithAbi,
  convertPrivateKernelResetInputsToWitnessMapWithAbi,
  convertPrivateKernelResetOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailInputsToWitnessMapWithAbi,
  convertPrivateKernelTailOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailToPublicInputsToWitnessMapWithAbi,
} from './noir-protocol-circuits-types/execution/client.js';
import { foreignCallHandler, prepareStepsForNative, parseBigEndianU32Array, witnessMapToBytes } from './utils.js';
import { ProvingStage, provingProgress } from '@obsidion/proving-progress';

// v5 proving smoke (throwaway): Node sink URL for the on-device proof + prover-input dump. Set on
// globalThis by wallet-mobile config.ts (via toDeviceUrl, so it tracks the dev machine across wifi
// changes). Read at call time; unset ⇒ dump disabled.

/**
 * Locally-defined `AbortError` factory + `checkAbort()` helper for the
 * cancel/speed-up plan. Mirrors `makeAbortError()` from
 * `@obsidion/sdk` (`packages/sdk/src/obsidion/cancel/abort.ts`); duplicated
 * here because the SDK's cancel barrel is not yet re-exported and the
 * mobile prover should not depend on `@obsidion/sdk`. The wallet's outer
 * `sendTx` catch path recognizes this by `(err as Error).name === 'AbortError'`.
 */
function makeAbortError(): Error {
  const e = new Error('AbortError');
  e.name = 'AbortError';
  return e;
}

/**
 * Cooperative phase-boundary abort check. Reads the wallet's registered
 * `ProvingOperationContext.abortController.signal` from the proving-progress
 * singleton and throws `AbortError` if it has fired. Defensive — does not rely
 * on `AbortSignal.throwIfAborted` (unverified on Hermes / RN 0.81).
 */
function checkAbort(): void {
  const ctx = provingProgress.getCurrentOperationContext();
  if (ctx?.abortController.signal.aborted === true) {
    throw makeAbortError();
  }
}

/**
 * Snapshot the current op id from the registered context so stage emits can
 * correlate to the in-flight tx. Returns `undefined` if no context is
 * registered (defensive — the wallet always registers before invoking the
 * prover, but a stray test or hot-reload edge could leave us empty).
 */
function currentOpId(): string | undefined {
  return provingProgress.getCurrentOperationContext()?.operationId;
}

/**
 * React Native Private Kernel Prover
 *
 * Implements PrivateKernelProver directly using native Barretenberg bindings
 * via bb-rn.js for efficient proof generation on mobile devices.
 */
export class BBRNPrivateKernelProver implements PrivateKernelProver {
  private api = new BarretenbergApiNative();
  private crsInitialized = false;
  protected artifactProvider: ArtifactProvider;

  constructor(
    protected simulator: CircuitSimulator,
    protected log: Logger = createLogger('bb-prover:rn'),
  ) {
    this.artifactProvider = new BundleArtifactProvider();
  }

  // ============================================================================
  // PrivateKernelProver Interface Implementation
  // ============================================================================

  public async generateInitOutput(
    inputs: PrivateKernelInitCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    const opId = currentOpId();
    provingProgress.emitStageComplete(ProvingStage.Simulating, opId);
    provingProgress.emitStageStart(ProvingStage.Witgen, opId);
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInitArtifact',
      convertPrivateKernelInitInputsToWitnessMapWithAbi,
      convertPrivateKernelInitOutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInit(
    inputs: PrivateKernelInitCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInitArtifact',
      convertPrivateKernelInitInputsToWitnessMapWithAbi,
      convertPrivateKernelInitOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInit2Output(
    inputs: PrivateKernelInit2CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    const opId = currentOpId();
    provingProgress.emitStageComplete(ProvingStage.Simulating, opId);
    provingProgress.emitStageStart(ProvingStage.Witgen, opId);
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInit2Artifact',
      convertPrivateKernelInit2InputsToWitnessMapWithAbi,
      convertPrivateKernelInit2OutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInit2(
    inputs: PrivateKernelInit2CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInit2Artifact',
      convertPrivateKernelInit2InputsToWitnessMapWithAbi,
      convertPrivateKernelInit2OutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInit3Output(
    inputs: PrivateKernelInit3CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    const opId = currentOpId();
    provingProgress.emitStageComplete(ProvingStage.Simulating, opId);
    provingProgress.emitStageStart(ProvingStage.Witgen, opId);
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInit3Artifact',
      convertPrivateKernelInit3InputsToWitnessMapWithAbi,
      convertPrivateKernelInit3OutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInit3(
    inputs: PrivateKernelInit3CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInit3Artifact',
      convertPrivateKernelInit3InputsToWitnessMapWithAbi,
      convertPrivateKernelInit3OutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInnerOutput(
    inputs: PrivateKernelInnerCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInnerArtifact',
      convertPrivateKernelInnerInputsToWitnessMapWithAbi,
      convertPrivateKernelInnerOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInner2Output(
    inputs: PrivateKernelInner2CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInner2Artifact',
      convertPrivateKernelInner2InputsToWitnessMapWithAbi,
      convertPrivateKernelInner2OutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInner2(
    inputs: PrivateKernelInner2CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInner2Artifact',
      convertPrivateKernelInner2InputsToWitnessMapWithAbi,
      convertPrivateKernelInner2OutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInner3Output(
    inputs: PrivateKernelInner3CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInner3Artifact',
      convertPrivateKernelInner3InputsToWitnessMapWithAbi,
      convertPrivateKernelInner3OutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInner3(
    inputs: PrivateKernelInner3CircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInner3Artifact',
      convertPrivateKernelInner3InputsToWitnessMapWithAbi,
      convertPrivateKernelInner3OutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInner(
    inputs: PrivateKernelInnerCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInnerArtifact',
      convertPrivateKernelInnerInputsToWitnessMapWithAbi,
      convertPrivateKernelInnerOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateResetOutput(
    inputs: PrivateKernelResetCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    const variantInputs = inputs.trimToSizes();
    const artifactName = getPrivateKernelResetArtifactName(inputs.dimensions);
    return await this.generateCircuitOutput(
      variantInputs,
      artifactName,
      convertPrivateKernelResetInputsToWitnessMapWithAbi,
      convertPrivateKernelResetOutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateReset(
    inputs: PrivateKernelResetCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    checkAbort();
    updateResetCircuitSampleInputs(inputs);
    const variantInputs = inputs.trimToSizes();
    const artifactName = getPrivateKernelResetArtifactName(inputs.dimensions);
    return await this.simulateCircuitOutput(
      variantInputs,
      artifactName,
      convertPrivateKernelResetInputsToWitnessMapWithAbi,
      convertPrivateKernelResetOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateTailOutput(
    inputs: PrivateKernelTailCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>> {
    checkAbort();
    if (!inputs.isForPublic()) {
      return await this.generateCircuitOutput(
        inputs,
        'PrivateKernelTailArtifact',
        convertPrivateKernelTailInputsToWitnessMapWithAbi,
        convertPrivateKernelTailOutputsFromWitnessMapWithAbi,
      );
    }
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelTailToPublicArtifact',
      convertPrivateKernelTailToPublicInputsToWitnessMapWithAbi,
      convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateTail(
    inputs: PrivateKernelTailCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>> {
    checkAbort();
    if (!inputs.isForPublic()) {
      return await this.simulateCircuitOutput(
        inputs,
        'PrivateKernelTailArtifact',
        convertPrivateKernelTailInputsToWitnessMapWithAbi,
        convertPrivateKernelTailOutputsFromWitnessMapWithAbi,
      );
    }
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelTailToPublicArtifact',
      convertPrivateKernelTailToPublicInputsToWitnessMapWithAbi,
      convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateHidingToRollupOutput(
    inputs: HidingKernelToRollupPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>> {
    checkAbort();
    return await this.generateCircuitOutput(
      inputs,
      'HidingKernelToRollup',
      convertHidingKernelToRollupInputsToWitnessMapWithAbi,
      convertPrivateKernelTailOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateHidingToPublicOutput(
    inputs: HidingKernelToPublicPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelTailCircuitPublicInputs>> {
    checkAbort();
    return await this.generateCircuitOutput(
      inputs,
      'HidingKernelToPublic',
      convertHidingKernelPublicInputsToWitnessMapWithAbi,
      convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi,
    );
  }

  // ============================================================================
  // Circuit Execution Methods
  // ============================================================================

  public async simulateCircuitOutput<
    I extends { toBuffer: () => Buffer },
    O extends PrivateKernelCircuitPublicInputs | PrivateKernelTailCircuitPublicInputs,
  >(
    inputs: I,
    circuitType: ClientProtocolArtifact,
    convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>,
    convertOutputs: (outputs: WitnessMap, abi: Abi) => O | Promise<O>,
  ): Promise<PrivateKernelSimulateOutput<O>> {
    const compiledCircuit: NoirCompiledCircuitWithName =
      await this.artifactProvider.getSimulatedClientCircuitArtifactByName(circuitType);
    // stdlib's NoirFunctionAbi and noir-types' Abi describe the same JSON;
    // the declarations diverged nominally in v5.
    const abi = compiledCircuit.abi as unknown as Abi;
    const t0 = Date.now();
    const witnessMap = await convertInputs(inputs, abi);
    const t1 = Date.now();
    const outputWitness = await this.simulator
      .executeProtocolCircuit(witnessMap, compiledCircuit, foreignCallHandler)
      .catch((err: Error) => {
        this.log.debug(`Failed to simulate ${circuitType}`, {
          circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
          error: err,
        });
        throw err;
      });
    const t2 = Date.now();

    // Pass entire outputWitness object to enable binary path if available
    const output = await convertOutputs(outputWitness as any, abi);
    const t3 = Date.now();

    const abiEncodeMs = t1 - t0;
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    const abiDecodeMs = t3 - t2;
    this.log.debug(
      `[Perf][Kernel][simulate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    );
    return await this.makeEmptyKernelSimulateOutput<O>(output, circuitType);
  }

  public async generateCircuitOutput<
    I extends { toBuffer: () => Buffer },
    O extends PrivateKernelCircuitPublicInputs | PrivateKernelTailCircuitPublicInputs,
  >(
    inputs: I,
    circuitType: ClientProtocolArtifact,
    convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>,
    convertOutputs: (outputs: WitnessMap, abi: Abi) => O | Promise<O>,
  ): Promise<PrivateKernelSimulateOutput<O>> {
    this.log.debug(`Generating witness for ${circuitType}`);
    const compiledCircuit: NoirCompiledCircuitWithName =
      await this.artifactProvider.getClientCircuitArtifactByName(circuitType);
    // See simulateCircuitOutput — same nominal NoirFunctionAbi/Abi divergence.
    const abi = compiledCircuit.abi as unknown as Abi;
    const t0 = Date.now();
    const witnessMap = await convertInputs(inputs, abi);
    const t1 = Date.now();
    const outputWitness = await this.simulator.executeProtocolCircuit(witnessMap, compiledCircuit, foreignCallHandler);
    const t2 = Date.now();
    // Pass entire outputWitness object to enable binary path if available
    const output = await convertOutputs(outputWitness as any, abi);
    const t3 = Date.now();
    const abiEncodeMs = t1 - t0;
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    const abiDecodeMs = t3 - t2;
    // console.log(
    //   `[Perf][Kernel][generate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    // );

    const verificationKey = await this.artifactProvider.getCircuitVkByName(circuitType);
    const bytecode = Buffer.from(compiledCircuit.bytecode, 'base64');

    const outputWitnessMap = outputWitness.witness;
    // Phase 1 optimization: stash binary witness on the Map so it flows
    // through the PXE into PrivateExecutionStep without type changes.
    // prepareStepsForNative will pick it up and skip witnessMapToBytes.
    if ((outputWitness as any).witnessBinary) {
      (outputWitnessMap as any).__witnessBinary = (outputWitness as any).witnessBinary;
    }

    const kernelOutput: PrivateKernelSimulateOutput<O> = {
      publicInputs: output,
      verificationKey,
      outputWitness: outputWitnessMap,
      bytecode,
    };
    return kernelOutput;
  }

  public async makeEmptyKernelSimulateOutput<
    PublicInputsType extends PrivateKernelTailCircuitPublicInputs | PrivateKernelCircuitPublicInputs,
  >(publicInputs: PublicInputsType, circuitType: ClientProtocolArtifact) {
    const kernelProofOutput: PrivateKernelSimulateOutput<PublicInputsType> = {
      publicInputs,
      verificationKey: await this.artifactProvider.getCircuitVkByName(circuitType),
      outputWitness: new Map(),
      bytecode: Buffer.from([]),
    };
    return kernelProofOutput;
  }

  // ============================================================================
  // CRS Initialization
  // ============================================================================

  private async ensureCRSInitialized(onProgress?: ProgressCallback): Promise<void> {
    if (this.crsInitialized) {
      return;
    }

    // this.log.info('Initializing CRS for proving');

    try {
      const srsSize = 2 ** 20;
      const grumpkinSize = 2 ** 16 + 1;

      // Crs.new() handles bundle loading internally and calls srsInitSrs
      await Crs.new(srsSize, onProgress, this.api);
      // console.log(`[BBRNPrivateKernelProver] BN254 SRS initialized`);

      // GrumpkinCrs.new() handles bundle loading internally and calls srsInitGrumpkinSrs
      await GrumpkinCrs.new(grumpkinSize, onProgress, this.api);
      // console.log(`[BBRNPrivateKernelProver] Grumpkin SRS initialized`);

      this.crsInitialized = true;
      // this.log.info('CRS initialization complete');
    } catch (error) {
      console.error(`[BBRNPrivateKernelProver] CRS initialization failed:`, error);
      this.log.error(`CRS initialization failed: ${error}`);
      throw new Error(`Failed to initialize CRS: ${error}`);
    }
  }
  // ============================================================================
  // Client IVC Proof Generation
  // ============================================================================

  public async createChonkProof(executionSteps: PrivateExecutionStep[]): Promise<ChonkProofWithPublicInputs> {
    checkAbort();
    const opId = currentOpId();
    provingProgress.emitStageComplete(ProvingStage.Witgen, opId);
    provingProgress.emitStageStart(ProvingStage.Proving, opId);

    const t0 = Date.now();

    await this.ensureCRSInitialized();
    const tCrs = Date.now();

    const rawStepsMessagePack = prepareStepsForNative(executionSteps);
    const tPrepare = Date.now();

    let proofBuf: Uint8Array;
    let vkBuf: Uint8Array;
    try {
      [proofBuf, vkBuf] = await this.api.acirProveAztecClient(rawStepsMessagePack);
    } catch (err: any) {
      const msg: string = err?.message ?? String(err);
      const isVerification = msg.includes('verification failed');
      const phase = isVerification ? 'Proof verification' : 'Proof generation';
      this.log.error(`${phase} failed: ${msg}`);
      throw new Error(`${phase} failed: ${msg}`);
    }
    const tProve = Date.now();

    // Native returns a flat buffer of 32-byte field chunks
    const proofBytes = new Uint8Array(proofBuf);
    const numFields = proofBytes.byteLength / 32;
    const fields: Uint8Array[] = new Array(numFields);
    for (let i = 0; i < numFields; i++) {
      fields[i] = proofBytes.subarray(i * 32, (i + 1) * 32);
    }
    const tParse = Date.now();

    this.log.info(
      `[Perf][Proof] createChonkProof: total=${tParse - t0}ms (crs=${tCrs - t0}, prep=${tPrepare - tCrs}, prove=${tProve - tPrepare}, parse=${tParse - tProve})`,
    );

    provingProgress.emitStageComplete(ProvingStage.Proving, opId);

    // v5 proving smoke (throwaway): ship the exact native-prover inputs (per-circuit bytecode +
    // witness + vk, the same bytes prepareStepsForNative feeds) AND the resulting proof to the Node
    // sink. Lets Node re-prove the identical inputs via bb.js to isolate native-prover vs witgen.
    // Fire-and-forget so it never blocks or fails the send.
    const PROOF_SINK_URL = (globalThis as any).__PROOF_SINK_URL as string | undefined;
    if (PROOF_SINK_URL) {
      try {
        const steps = executionSteps.map((s) => {
          const hasBinary = !!(s.witness as any).__witnessBinary;
          const witnessBin = hasBinary
            ? ((s.witness as any).__witnessBinary as Uint8Array)
            : witnessMapToBytes(s.witness);
          return {
            functionName: s.functionName,
            bytecodeB64: Buffer.from(s.bytecode).toString('base64'),
            witnessB64: Buffer.from(witnessBin).toString('base64'),
            vkB64: Buffer.from(s.vk).toString('base64'),
          };
        });
        const body = JSON.stringify({
          numFields,
          proofB64: Buffer.from(proofBytes).toString('base64'),
          numSteps: steps.length,
          steps,
        });
        this.log.info(`[ProofDump] posting ${steps.length} steps, ${(body.length / 1e6).toFixed(1)}MB -> ${PROOF_SINK_URL}`);
        void fetch(PROOF_SINK_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        })
          .then(() => this.log.info(`[ProofDump] posted ${steps.length} steps + ${numFields}-field proof to sink`))
          .catch((e) => this.log.info(`[ProofDump] sink post failed: ${e}`));
      } catch (e) {
        this.log.info(`[ProofDump] encode failed: ${e}`);
      }
    }

    return ChonkProofWithPublicInputs.fromBufferArray(fields);
  }

  public async computeGateCountForCircuit(bytecode: Buffer, _circuitName?: string): Promise<number> {
    await this.ensureCRSInitialized();
    const packedSteps = new Encoder({ useRecords: false }).pack([
      {
        functionName: 'gates',
        bytecode: ungzip(bytecode),
        witness: new Uint8Array(),
        vk: new Uint8Array(),
      },
    ]);
    try {
      const countsBuf = await this.api.acirGatesAztecClient(packedSteps);
      const counts = parseBigEndianU32Array(new Uint8Array(countsBuf));
      return counts[1] ?? 0;
    } catch (err: any) {
      const msg: string = err?.message ?? String(err);
      this.log.error(`Gate count computation failed: ${msg}`);
      throw new Error(`Gate count computation failed: ${msg}`);
    }
  }
}
