import { createLogger } from '@aztec/foundation/log';
import {
  type ExecutionError,
  type ForeignCallInput,
  type ForeignCallOutput,
  executeCircuitWithReturnWitness,
} from '@aztec/noir-acvm_js';
import type { FunctionDebugMetadata } from '@aztec/stdlib/abi';
import type { NoirCallStack } from '@aztec/stdlib/errors';

import { resolveOpcodeLocations, traverseCauseChain } from '../../common/errors.js';
import type { ACVMWitness } from './acvm_types.js';

// // Public ACVM types - matches upstream @noir-lang/acvm_js signature
// export type ForeignCallInput = string[];
// export type ForeignCallOutput = string[];

/**
 * The callback interface for the ACIR - uses public ACVM types.
 */
export type ACIRCallback = Record<string, (...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>>;

// Internal stub types for WASM (not used in mobile)
// type InternalForeignCallInput = { name: string; args: any[] };
// type InternalForeignCallOutput = any[];
// type ExecutionError = Error & { callStack?: any; brilligFunctionId?: number };
// async function executeCircuitWithReturnWitness(
//   _acir: Buffer,
//   _initialWitness: Map<number, string>,
//   _cb: (name: string, args: InternalForeignCallInput[]) => Promise<InternalForeignCallOutput[]>,
// ): Promise<{ solvedWitness: Map<number, string>; returnWitness: Map<number, string> }> {
//   throw new Error('WASM ACVM not available on mobile build');
// }

export type ACIRCallbackStats = { times: number[] };

/**
 * The result of executing an ACIR.
 */
export interface ACIRExecutionResult {
  /**
   * An execution result contains two witnesses.
   * 1. The partial witness of the execution.
   * 2. The return witness which contains the given public return values within the full witness.
   */
  partialWitness: ACVMWitness;
  returnWitness: ACVMWitness;
  oracles?: Record<string, ACIRCallbackStats>;
}

/**
 * The function call that executes an ACIR.
 * @param acir - The ACIR circuit bytecode to execute.
 * @param initialWitness - The initial witness map defining all of the inputs to `circuit`.
 * @param callback - A callback to process any foreign calls from the circuit.
 * @returns The solved witness calculated by executing the circuit on the provided inputs, as well as the return
 * witness indices as specified by the circuit.
 */
export async function acvm(
  acir: Buffer,
  initialWitness: ACVMWitness,
  callback: ACIRCallback,
): Promise<ACIRExecutionResult> {
  const logger = createLogger('simulator:acvm');

  const solvedAndReturnWitness = await executeCircuitWithReturnWitness(
    acir,
    initialWitness,
    (name: string, args: ForeignCallInput[]) => {
      try {
        logger.debug(`Oracle callback ${name}`);
        const oracleFunction = callback[name];
        if (!oracleFunction) {
          throw new Error(`Oracle callback ${name} not found`);
        }

        return oracleFunction.call(callback, ...(args as any));
      } catch (err) {
        let typedError: Error;
        if (err instanceof Error) {
          typedError = err;
        } else {
          typedError = new Error(`Error in oracle callback ${err}`);
        }
        logger.error(`Error in oracle callback ${name}: ${typedError.message}`);
        throw typedError;
      }
    },
  ).catch((err: Error) => {
    // Wasm callbacks act as a boundary for stack traces, so we capture it here and complete the error if it happens.
    const stack = new Error().stack;

    traverseCauseChain(err, cause => {
      if (cause.stack) {
        cause.stack += stack;
      }
    });

    throw err;
  });

  return {
    partialWitness: solvedAndReturnWitness.solvedWitness,
    returnWitness: solvedAndReturnWitness.returnWitness,
  };
}

/**
 * Extracts the call stack from an thrown by the acvm.
 * @param error - The error to extract from.
 * @param debug - The debug metadata of the function called.
 * @returns The call stack, if available.
 */
export function extractCallStack(
  error: Error | ExecutionError,
  debug?: FunctionDebugMetadata,
): NoirCallStack | undefined {
  if (!('callStack' in error) || !error.callStack) {
    return undefined;
  }
  const { callStack, brilligFunctionId } = error;
  if (!debug) {
    return callStack;
  }

  try {
    return resolveOpcodeLocations(callStack, debug.debugSymbols, debug.files, brilligFunctionId);
  } catch {
    return callStack;
  }
}
