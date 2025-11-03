// ============================================================================
// Type Exports (matching @noir-lang/acvm_js API)
// ============================================================================

import { NativeModules } from "react-native"

export type WitnessMap = Map<number, string>

export type ForeignCallInput = string[]
export type ForeignCallOutput = string | string[]

/**
 * A callback which performs a foreign call and returns the response.
 * @callback ForeignCallHandler
 * @param {string} name - The identifier for the type of foreign call being performed.
 * @param {string[][]} inputs - An array of hex encoded inputs to the foreign call.
 * @returns {Promise<string[]>} outputs - An array of hex encoded outputs containing the results of the foreign call.
 */
export type ForeignCallHandler = (
  name: string,
  inputs: ForeignCallInput[],
) => Promise<ForeignCallOutput[]>

export type RawAssertionPayload = {
  selector: string
  data: string[]
}

export type ExecutionError = Error & {
  callStack?: string[]
  rawAssertionPayload?: RawAssertionPayload
  acirFunctionId?: number
  brilligFunctionId?: number
}

export type OracleRequest = { name: string; args: string[][] }

export type BeginOrResumeResult =
  | { done: true; partialWitness: Array<[number, string]>; returnWitness: number[] }
  | { done: false; token: string; requests: OracleRequest[] }

// ============================================================================
// Native Module Interface
// ============================================================================

type NativeModuleShape = {
  beginExecuteUserCircuit(base64Acir: string, witnessJson: string): Promise<string>
  resumeExecuteUserCircuit(token: string, responsesJson: string): Promise<string>
  executeProtocolCircuit(base64Acir: string, witnessJson: string): Promise<string>
}

// Static access to native module
function getNative(): NativeModuleShape {
  const mod = NativeModules.ACVMNative as NativeModuleShape | undefined
  if (!mod) throw new Error("ACVMNative module not linked")
  return mod
}

// ============================================================================
// Main Execution Functions
// ============================================================================

export async function beginExecuteUserCircuit(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
): Promise<BeginOrResumeResult> {
  // console.log(`[acvm_rn_js] beginExecuteUserCircuit called with ${witness.length} witness entries`)
  const base64Acir = Buffer.from(acirBytes).toString("base64")
  const witnessJson = JSON.stringify(witness)
  const resJson = await getNative().beginExecuteUserCircuit(base64Acir, witnessJson)
  const result = JSON.parse(resJson)
  // console.log(`[acvm_rn_js] Native returned:`, {
  //   done: result.done,
  //   hasPartialWitness: result.done ? result.partialWitness?.length : "N/A",
  //   hasReturnWitness: result.done ? result.returnWitness?.length : "N/A",
  //   returnWitnessType: result.done ? typeof result.returnWitness : "N/A",
  //   returnWitnessIsArray: result.done ? Array.isArray(result.returnWitness) : "N/A",
  //   returnWitness: result.done ? result.returnWitness : "N/A",
  // })
  return result
}

export async function resumeExecuteUserCircuit(
  token: string,
  responses: any[][],
): Promise<BeginOrResumeResult> {
  // console.log(`[acvm_rn_js] resumeExecuteUserCircuit called`)
  const resJson = await getNative().resumeExecuteUserCircuit(token, JSON.stringify(responses))
  const result = JSON.parse(resJson)
  // console.log(`[acvm_rn_js] Native returned:`, {
  //   done: result.done,
  //   hasPartialWitness: result.done ? result.partialWitness?.length : "N/A",
  //   hasReturnWitness: result.done ? result.returnWitness?.length : "N/A",
  //   returnWitnessType: result.done ? typeof result.returnWitness : "N/A",
  //   returnWitnessIsArray: result.done ? Array.isArray(result.returnWitness) : "N/A",
  //   returnWitness: result.done ? result.returnWitness : "N/A",
  // })
  return result
}

export async function executeProtocolCircuit(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
): Promise<{ witness: Array<[number, string]>; durationMs: number } | { error: any }> {
  const base64Acir = Buffer.from(acirBytes).toString("base64")
  const witnessJson = JSON.stringify(witness)
  const resJson = await getNative().executeProtocolCircuit(base64Acir, witnessJson)
  const res = JSON.parse(resJson)
  // if (!("error" in res)) {
  //   console.log(`[Perf][ACVMRN] Protocol exec duration=${res.durationMs}ms`)
  // }
  return res
}

// ============================================================================
// Additional API Functions (for compatibility with @noir-lang/acvm_js)
// ============================================================================

/**
 * Executes an ACIR circuit to generate the solved witness from the initial witness.
 * This is a wrapper around the user circuit execution for compatibility.
 */
export async function executeCircuit(
  program: Uint8Array,
  initialWitness: Map<number, string>,
  foreignCallHandler: ForeignCallHandler,
): Promise<Map<number, string>> {
  const witnessPairs = Array.from(initialWitness.entries())
  let res = await beginExecuteUserCircuit(program, witnessPairs)

  while (!res.done) {
    const responses: ForeignCallOutput[] = []
    for (const request of res.requests) {
      const response = await foreignCallHandler(request.name, request.args)
      responses.push(...response)
    }
    res = await resumeExecuteUserCircuit(res.token, responses as any)
  }

  return new Map(res.partialWitness)
}

/**
 * Default export for compatibility with some import patterns
 */
export default async function initACVM() {
  // No-op for React Native - native module is always available
  return Promise.resolve()
}
