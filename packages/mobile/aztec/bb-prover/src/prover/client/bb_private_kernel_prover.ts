import { createLogger } from '@aztec/foundation/log';
import {
  getPrivateKernelResetArtifactName,
  updateResetCircuitSampleInputs,
} from '@aztec/noir-protocol-circuits-types/client';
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
  foreignCallHandler,
} from '../../internalized/client.js';
import type { ArtifactProvider, ClientProtocolArtifact } from '@aztec/noir-protocol-circuits-types/types';
import type { Abi, WitnessMap } from '@aztec/noir-types';
import type { CircuitSimulator } from '@aztec/simulator/client';
import type { PrivateKernelProver } from '@aztec/stdlib/interfaces/client';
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
import type { NoirCompiledCircuitWithName } from '@aztec/stdlib/noir';
import type { ClientIvcProofWithPublicInputs } from '@aztec/stdlib/proofs';
import type { CircuitSimulationStats } from '@aztec/stdlib/stats';
import { mapProtocolArtifactNameToCircuitName } from '@aztec/noir-protocol-circuits-types/types';

export abstract class BBPrivateKernelProver implements PrivateKernelProver {
  constructor(
    protected artifactProvider: ArtifactProvider,
    protected simulator: CircuitSimulator,
    protected log = createLogger('bb-prover'),
  ) {}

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
    // this.log.info(`[BBPrivateKernelProver.simulateCircuitOutput] Received outputWitness:`, {
    //   hasOutputWitness: !!outputWitness,
    //   outputWitnessType: outputWitness?.constructor?.name,
    //   hasWitnessProperty: "witness" in (outputWitness || {}),
    //   witnessValue: outputWitness?.witness,
    //   witnessType: outputWitness?.witness?.constructor?.name,
    //   witnessSize: outputWitness?.witness?.size,
    //   outputWitnessKeys: Object.keys(outputWitness || {}),
    // })
    console.log(`[BBPrivateKernelProver.simulateCircuitOutput] Received outputWitness:`, {
      hasOutputWitness: !!outputWitness,
      outputWitnessType: outputWitness?.constructor?.name,
      hasWitnessProperty: 'witness' in (outputWitness || {}),
      witnessValue: outputWitness?.witness,
      witnessType: outputWitness?.witness?.constructor?.name,
      witnessSize: outputWitness?.witness?.size,
      outputWitnessKeys: Object.keys(outputWitness || {}),
      hasWitnessBinary: 'witnessBinary' in (outputWitness || {}),
      witnessBinaryType: typeof (outputWitness as any)?.witnessBinary,
      witnessBinaryLength: (outputWitness as any)?.witnessBinary?.length,
    });

    console.log('[BBPrivateKernelProver] About to call convertOutputs with:', {
      passingEntireObject: true,
      circuitType,
    });

    // ⚡ OPTIMIZATION: Pass entire outputWitness object to enable binary path
    // If witnessBinary is present, convertOutputs will use it directly (saves ~130ms!)
    const output = await convertOutputs(outputWitness as any, compiledCircuit.abi);
    console.log(`[BBPrivateKernelProver.simulateCircuitOutput] Output received, success!`);
    const t3 = Date.now();
    console.log('1');
    const abiEncodeMs = t1 - t0;
    console.log('2');
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    console.log('3');
    const abiDecodeMs = t3 - t2;
    this.log.info(
      `[Perf][Kernel][simulate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    );

    // this.log.debug(`Simulated ${circuitType}`, {
    //   eventName: "circuit-simulation",
    //   circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
    //   duration: outputWitness.duration,
    //   inputSize: inputs.toBuffer().length,
    //   outputSize: output.toBuffer().length,
    // } satisfies CircuitSimulationStats)
    console.log(`Simulated ${circuitType}`, {
      eventName: 'circuit-simulation',
      circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
      duration: outputWitness.duration,
      inputSize: inputs.toBuffer().length,
      outputSize: output.toBuffer().length,
    } satisfies CircuitSimulationStats);

    console.log('[BBPrivateKernelProver] About to call output.toBuffer()...');
    try {
      const outputBuffer = output.toBuffer();
      console.log('[BBPrivateKernelProver] output.toBuffer() succeeded, length:', outputBuffer.length);
    } catch (err) {
      console.error('[BBPrivateKernelProver] output.toBuffer() FAILED:', err);
      console.error('[BBPrivateKernelProver] Error stack:', (err as Error).stack);
      throw err;
    }

    console.log('[BBPrivateKernelProver] About to call makeEmptyKernelSimulateOutput...');
    const kernelOutput = await this.makeEmptyKernelSimulateOutput<O>(output, circuitType);
    console.log('[BBPrivateKernelProver] makeEmptyKernelSimulateOutput returned');

    // Deep inspection to find Uint8Arrays in the output
    const inspectForUint8Arrays = (obj: any, path = 'kernelOutput'): void => {
      if (obj === null || obj === undefined) return;

      if (obj instanceof Uint8Array) {
        // console.log(`[FOUND Uint8Array] at ${path}: length=${obj.length}`);
        return;
      }

      if (Array.isArray(obj)) {
        obj.forEach((item, idx) => inspectForUint8Arrays(item, `${path}[${idx}]`));
        return;
      }

      if (typeof obj === 'object') {
        for (const key in obj) {
          inspectForUint8Arrays(obj[key], `${path}.${key}`);
        }
      }
    };

    console.log('[BBPrivateKernelProver] Inspecting kernelOutput for Uint8Arrays...');
    inspectForUint8Arrays(kernelOutput);
    console.log('[BBPrivateKernelProver] Returning kernelOutput');

    return kernelOutput;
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
    // ⚡ OPTIMIZATION: Pass entire outputWitness object to enable binary path
    // If witnessBinary is present, convertOutputs will use it directly (saves ~130ms!)
    const output = await convertOutputs(outputWitness as any, compiledCircuit.abi);
    const t3 = Date.now();
    const abiEncodeMs = t1 - t0;
    const execMs = (outputWitness as any).duration ?? t2 - t1;
    const abiDecodeMs = t3 - t2;
    this.log.info(
      `[Perf][Kernel][generate] ${circuitType}: encode=${abiEncodeMs.toFixed(1)}ms exec=${execMs.toFixed(1)}ms decode=${abiDecodeMs.toFixed(1)}ms`,
    );

    // this.log.debug(`Generated witness for ${circuitType}`, {
    //   eventName: "circuit-witness-generation",
    //   circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
    //   duration: outputWitness.duration,
    //   inputSize: inputs.toBuffer().length,
    //   outputSize: output.toBuffer().length,
    // } satisfies CircuitWitnessGenerationStats)
    // console.log(`Generated witness for ${circuitType}`, {
    //   eventName: "circuit-witness-generation",
    //   circuitName: mapProtocolArtifactNameToCircuitName(circuitType),
    //   duration: outputWitness.duration,
    //   inputSize: inputs.toBuffer().length,
    //   outputSize: output.toBuffer().length,
    // } satisfies CircuitWitnessGenerationStats)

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

  public createClientIvcProof(_executionSteps: PrivateExecutionStep[]): Promise<ClientIvcProofWithPublicInputs> {
    throw new Error('Not implemented');
  }

  public computeGateCountForCircuit(_bytecode: Buffer, _circuitName: string): Promise<number> {
    throw new Error('Not implemented');
  }
}
