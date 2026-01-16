import { createLogger, type Logger } from '@aztec/foundation/log';
import type { CircuitSimulator } from '@aztec/simulator/client';
import type {
  HidingKernelToPublicPrivateInputs,
  HidingKernelToRollupPrivateInputs,
  PrivateExecutionStep,
  PrivateKernelCircuitPublicInputs,
  PrivateKernelInitCircuitPrivateInputs,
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
import { BarretenbergApiNative, Crs, GrumpkinCrs, type ProgressCallback } from '@aztec/bb.js';
import {
  mapProtocolArtifactNameToCircuitName,
  type ArtifactProvider,
  type ClientProtocolArtifact,
} from '@aztec/noir-protocol-circuits-types/types';

import type { Abi, WitnessMap } from '@aztec/noir-types';
import type { NoirCompiledCircuitWithName } from '@aztec/stdlib/noir';
import type { CircuitSimulationStats } from '@aztec/stdlib/stats';

// Import internalized conversion functions (async, optimized for RN)
import {
  convertHidingKernelPublicInputsToWitnessMapWithAbi,
  convertHidingKernelToRollupInputsToWitnessMapWithAbi,
  convertPrivateKernelInitInputsToWitnessMapWithAbi,
  convertPrivateKernelInitOutputsFromWitnessMapWithAbi,
  convertPrivateKernelInnerInputsToWitnessMapWithAbi,
  convertPrivateKernelInnerOutputsFromWitnessMapWithAbi,
  convertPrivateKernelResetInputsToWitnessMapWithAbi,
  convertPrivateKernelResetOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailForPublicOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailInputsToWitnessMapWithAbi,
  convertPrivateKernelTailOutputsFromWitnessMapWithAbi,
  convertPrivateKernelTailToPublicInputsToWitnessMapWithAbi,
} from './noir-protocol-circuits-types/execution/client.js';
import { foreignCallHandler, prepareStepsForNative, parseBigEndianU32Array, parseChonkProof } from './utils.js';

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
    return await this.simulateCircuitOutput(
      inputs,
      'PrivateKernelInitArtifact',
      convertPrivateKernelInitInputsToWitnessMapWithAbi,
      convertPrivateKernelInitOutputsFromWitnessMapWithAbi,
    );
  }

  public async generateInnerOutput(
    inputs: PrivateKernelInnerCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
    return await this.generateCircuitOutput(
      inputs,
      'PrivateKernelInnerArtifact',
      convertPrivateKernelInnerInputsToWitnessMapWithAbi,
      convertPrivateKernelInnerOutputsFromWitnessMapWithAbi,
    );
  }

  public async simulateInner(
    inputs: PrivateKernelInnerCircuitPrivateInputs,
  ): Promise<PrivateKernelSimulateOutput<PrivateKernelCircuitPublicInputs>> {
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
    const t0 = Date.now();
    const witnessMap = await convertInputs(inputs, compiledCircuit.abi);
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
    const output = await convertOutputs(outputWitness as any, compiledCircuit.abi);
    const t3 = Date.now();

    const abiEncodeMs = t1 - t0;
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    const abiDecodeMs = t3 - t2;
    this.log.info(
      `[Perf][Kernel][simulate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    );

    console.log(`Simulated ${circuitType}`, {
      eventName: 'circuit-simulation',
      circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
      duration: outputWitness.duration,
      inputSize: inputs.toBuffer().length,
      outputSize: output.toBuffer().length,
    } satisfies CircuitSimulationStats);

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
    const t0 = Date.now();
    const witnessMap = await convertInputs(inputs, compiledCircuit.abi);
    const t1 = Date.now();
    const outputWitness = await this.simulator.executeProtocolCircuit(witnessMap, compiledCircuit, foreignCallHandler);
    const t2 = Date.now();
    // Pass entire outputWitness object to enable binary path if available
    const output = await convertOutputs(outputWitness as any, compiledCircuit.abi);
    const t3 = Date.now();
    const abiEncodeMs = t1 - t0;
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    const abiDecodeMs = t3 - t2;
    // console.log(
    //   `[Perf][Kernel][generate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    // );

    const verificationKey = await this.artifactProvider.getCircuitVkByName(circuitType);
    const bytecode = Buffer.from(compiledCircuit.bytecode, 'base64');

    const kernelOutput: PrivateKernelSimulateOutput<O> = {
      publicInputs: output,
      verificationKey,
      outputWitness: outputWitness.witness,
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
    const t0 = Date.now();

    await this.ensureCRSInitialized();
    const tCrs = Date.now();

    const rawStepsMessagePack = prepareStepsForNative(executionSteps);
    const tPrepare = Date.now();

    const [proofMsgpack] = await this.api.acirProveAztecClient(rawStepsMessagePack);
    const tProve = Date.now();

    const frFields = parseChonkProof(proofMsgpack);
    const tParse = Date.now();

    console.log(
      `[Perf][Proof] createChonkProof: total=${tParse - t0}ms (crs=${tCrs - t0}, prep=${tPrepare - tCrs}, prove=${tProve - tPrepare}, parse=${tParse - tProve})`,
    );

    // SHOULD OPTIMIZE:
    // total: 11.2 secs
    // inner proving in rs_acir_prove_aztec_client: 10.2 secs
    // diff: 1 secs
    // breakdown:
    // - ensure CRS initialized: 0.2 secs
    // - prepare steps for native: 0.3 secs
    // - call native prover: bridge / in-rust overhead: 0.5 secs

    return new ChonkProofWithPublicInputs(frFields);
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
    const countsBuf = await this.api.acirGatesAztecClient(packedSteps);
    // Buffer format from C++: [4-byte byte_length][4-byte gate_count]
    // Parse both u32 values and return the second one (actual gate count)
    const counts = parseBigEndianU32Array(new Uint8Array(countsBuf));
    return counts[1] ?? 0;
  }
}
