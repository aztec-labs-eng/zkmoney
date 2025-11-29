// ============================================================================
// Type Exports (matching @noir-lang/acvm_js API)
// ============================================================================

import { NativeModules } from "react-native"
import { Encoder, Decoder, unpack } from "msgpackr" // Fast MessagePack for JSI

// ============================================================================
// Binary Witness Format (10-20x faster than unpacking hex strings!)
// ============================================================================

/**
 * Decode binary witness format to WitnessMap
 * Format: 4 bytes (big-endian u32 index) + 32 bytes (field element)
 */
function decodeBinaryWitness(binary: Uint8Array): Array<[number, string]> {
  // const t_start = performance.now()
  const result: Array<[number, string]> = []
  let offset = 0

  while (offset + 36 <= binary.length) {
    // Read index (4 bytes, big-endian)
    const index =
      (binary[offset] << 24) |
      (binary[offset + 1] << 16) |
      (binary[offset + 2] << 8) |
      binary[offset + 3]
    offset += 4

    // Read field element (32 bytes) and convert to hex
    const fieldBytes = binary.slice(offset, offset + 32)
    const hexValue =
      "0x" +
      Array.from(fieldBytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    offset += 32

    result.push([index, hexValue])
  }

  // const duration = performance.now() - t_start
  // console.log(
  //   `[decodeBinaryWitness] Decoded ${result.length} witnesses in ${duration.toFixed(1)}ms`,
  // )

  return result
}

/**
 * NEW: Decode binary witness format directly to Map (for binary-optimized path)
 * This keeps data in Uint8Array format for faster downstream processing
 */
export function decodeBinaryWitnessToMap(binary: Uint8Array): Map<number, Uint8Array> {
  const t_start = performance.now()
  const result = new Map<number, Uint8Array>()
  let offset = 0

  while (offset + 36 <= binary.length) {
    // Read index (4 bytes, big-endian)
    const index =
      (binary[offset] << 24) |
      (binary[offset + 1] << 16) |
      (binary[offset + 2] << 8) |
      binary[offset + 3]
    offset += 4

    // Read field element (32 bytes) - keep as Uint8Array!
    const fieldBytes = binary.slice(offset, offset + 32)
    offset += 32

    result.set(index, fieldBytes)
  }

  const duration = performance.now() - t_start
  console.log(
    `[decodeBinaryWitnessToMap] Decoded ${result.size} witnesses to binary map in ${duration.toFixed(1)}ms`,
  )

  return result
}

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

// Internal type from Rust (with binary witness format)
type BeginOrResumeResultRust =
  | { done: true; partialWitnessBinary: Uint8Array; returnWitness: number[] }
  | { done: false; token: string; requests: OracleRequest[] }

// NEW: Binary-optimized protocol circuit result (no hex conversion!)
export type ProtocolCircuitResultBinary = {
  witnessBinary: Uint8Array
  durationMs: number
}

// ============================================================================
// Native Module Interface
// ============================================================================

type NativeModuleShape = {
  beginExecuteUserCircuit(base64Acir: string, witnessJson: string): Promise<string>
  resumeExecuteUserCircuit(token: string, responsesJson: string): Promise<string>
  executeProtocolCircuit(base64Acir: string, witnessJson: string): Promise<string>
}

// Static access to native module (legacy Promise bridge - unused with JSI)
function getNative(): NativeModuleShape {
  const mod = NativeModules.ACVMNative as NativeModuleShape | undefined
  if (!mod) throw new Error("ACVMNative module not linked")
  return mod
}

// ============================================================================
// JSI Fast-Path (Zero-copy ArrayBuffer communication)
// ============================================================================

// JSI module installed on globalThis by native
interface ACVMNativeJSI {
  executeProtocolCircuit(
    acirBytes: ArrayBuffer,
    witnessPairs: Array<[number, string]>,
  ): Promise<ArrayBuffer>
  beginExecuteUserCircuit(
    acirBytes: ArrayBuffer,
    witnessPairs: Array<[number, string]>,
  ): Promise<ArrayBuffer>
  resumeExecuteUserCircuit(token: string, responses: any[][]): Promise<ArrayBuffer>
}

// Install JSI bindings at module load time
try {
  const ACVMNativeJSIModule = NativeModules.ACVMNativeJSI as { install?: () => boolean } | undefined
  if (ACVMNativeJSIModule && typeof ACVMNativeJSIModule.install === "function") {
    console.log("[acvm_rn_js] 🔧 Installing JSI bindings...")
    const success = ACVMNativeJSIModule.install()
    console.log("[acvm_rn_js] 📊 install() returned:", success)
  } else {
    console.error("[acvm_rn_js] ❌ ACVMNativeJSI module not found or no install() method")
  }
} catch (error) {
  console.error("[acvm_rn_js] ❌ Error during JSI installation:", error)
}

const jsi = (globalThis as any).__acvmnative as ACVMNativeJSI | undefined
const hasJSI = typeof jsi?.executeProtocolCircuit === "function"

if (hasJSI) {
  console.log("[acvm_rn_js] ✅ JSI fast-path available (zero-copy ArrayBuffer)")
} else {
  console.error("[acvm_rn_js] ❌ JSI not available - circuit execution will fail")
  console.error("[acvm_rn_js]    Check native logs for JSI installation errors")
}

// MessagePack encoder/decoder for JSI communication
const encoder = new Encoder({ useRecords: false })
const decoder = new Decoder({
  useRecords: false,
  mapsAsObjects: true, // Ensure MessagePack maps are decoded as plain JS objects
})

// ============================================================================
// Main Execution Functions
// ============================================================================

export async function beginExecuteUserCircuit(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
): Promise<BeginOrResumeResult> {
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available - cannot execute circuit")
  }

  // console.log(
  //   "[beginExecuteUserCircuit] Starting JSI call with",
  //   acirBytes.length,
  //   "ACIR bytes,",
  //   witness.length,
  //   "witness pairs",
  // )

  // JSI fast-path: Zero-copy ArrayBuffer + MessagePack
  const { buffer, byteOffset, byteLength } = acirBytes
  const acirAB = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer

  // console.log("[beginExecuteUserCircuit] Calling jsi.beginExecuteUserCircuit...")
  const resultAB = await jsi.beginExecuteUserCircuit(acirAB, witness)

  if (!resultAB) {
    throw new Error("JSI returned undefined result")
  }

  // Decode MessagePack result
  const t_unpack = performance.now()
  const result = unpack(new Uint8Array(resultAB)) as BeginOrResumeResultRust
  const unpack_ms = performance.now() - t_unpack

  // // DEBUG: Log what we got from Rust
  // // console.log("[beginExecuteUserCircuit] Result keys:", Object.keys(result))
  // // console.log("[beginExecuteUserCircuit] Result.done:", result.done)
  // if (result.done) {
  //   console.log(
  //     "[beginExecuteUserCircuit] Has partialWitnessBinary?",
  //     "partialWitnessBinary" in result,
  //   )
  //   console.log("[beginExecuteUserCircuit] Has partialWitness?", "partialWitness" in result)
  //   if ("partialWitnessBinary" in result) {
  //     console.log(
  //       "[beginExecuteUserCircuit] partialWitnessBinary size:",
  //       result.partialWitnessBinary.length,
  //     )
  //   }
  // }

  // If done, decode binary witness
  if (result.done && "partialWitnessBinary" in result) {
    const t_decode = performance.now()
    const partialWitness = decodeBinaryWitness(result.partialWitnessBinary)
    const decode_ms = performance.now() - t_decode
    // console.log(
    //   `[beginExecuteUserCircuit] unpack=${unpack_ms.toFixed(1)}ms decode=${decode_ms.toFixed(1)}ms`,
    // )

    // Replace binary with decoded array for backward compatibility
    return {
      done: true,
      partialWitness,
      returnWitness: result.returnWitness,
    }
  }

  // console.log(`[beginExecuteUserCircuit] unpack=${unpack_ms.toFixed(1)}ms (pending)`)
  return result as BeginOrResumeResult
}

export async function resumeExecuteUserCircuit(
  token: string,
  responses: any[][],
): Promise<BeginOrResumeResult> {
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available - cannot execute circuit")
  }

  // JSI fast-path
  const resultAB = await jsi.resumeExecuteUserCircuit(token, responses)

  // Decode MessagePack result
  const result = unpack(new Uint8Array(resultAB)) as BeginOrResumeResultRust

  // If done, decode binary witness
  if (result.done && "partialWitnessBinary" in result) {
    const partialWitness = decodeBinaryWitness(result.partialWitnessBinary)

    return {
      done: true,
      partialWitness,
      returnWitness: result.returnWitness,
    }
  }

  return result as BeginOrResumeResult
}

export async function executeProtocolCircuit(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
): Promise<{ witness: Array<[number, string]>; durationMs: number } | { error: any }> {
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available - cannot execute circuit")
  }

  const t_start = performance.now()

  // JSI fast-path: Zero-copy ArrayBuffer + MessagePack
  const { buffer, byteOffset, byteLength } = acirBytes
  const acirAB = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer

  const t_jsi_start = performance.now()
  const resultAB = await jsi.executeProtocolCircuit(acirAB, witness)
  const jsi_ms = performance.now() - t_jsi_start

  // Decode MessagePack result
  const t_unpack_start = performance.now()
  const packed = unpack(new Uint8Array(resultAB)) as {
    witnessBinary: Uint8Array
    durationMs: number
  }
  const unpack_ms = performance.now() - t_unpack_start

  // Decode binary witness (FAST!)
  const t_decode_start = performance.now()
  const witnessArray = decodeBinaryWitness(packed.witnessBinary)
  const decode_ms = performance.now() - t_decode_start

  const total_ms = performance.now() - t_start

  console.log(
    `[executeProtocolCircuit] ⚡ jsi=${jsi_ms.toFixed(1)}ms unpack=${unpack_ms.toFixed(1)}ms decode=${decode_ms.toFixed(1)}ms total=${total_ms.toFixed(1)}ms (${witnessArray.length} witnesses)`,
  )

  return {
    witness: witnessArray,
    durationMs: packed.durationMs,
  }
}

/**
 * NEW: Execute protocol circuit and return BINARY witness (no hex conversion!)
 * This is 10-20x faster for downstream ABI decoding that can work with binary.
 */
export async function executeProtocolCircuitBinary(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
): Promise<ProtocolCircuitResultBinary> {
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available - cannot execute circuit")
  }

  const t_prep = performance.now()
  const { buffer, byteOffset, byteLength } = acirBytes
  const acirAB = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer
  const prep_ms = performance.now() - t_prep

  const t_jsi = performance.now()
  const resultAB = await jsi.executeProtocolCircuit(acirAB, witness)
  const jsi_ms = performance.now() - t_jsi

  const t_unpack = performance.now()
  const packed = unpack(new Uint8Array(resultAB)) as {
    witnessBinary: Uint8Array
    durationMs: number
  }
  const unpack_ms = performance.now() - t_unpack

  console.log(
    `[executeProtocolCircuitBinary] ⚡ prep=${prep_ms.toFixed(1)}ms jsi=${jsi_ms.toFixed(1)}ms unpack=${unpack_ms.toFixed(1)}ms total=${(performance.now() - t_prep).toFixed(1)}ms (binary witness: ${packed.witnessBinary.length} bytes)`,
  )

  return packed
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

export async function executeCircuitWithReturnWitness(
  _acir: Buffer,
  _initialWitness: Map<number, string>,
  _cb: (name: string, args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>,
): Promise<{ solvedWitness: Map<number, string>; returnWitness: Map<number, string> }> {
  throw new Error("WASM ACVM not available on mobile build")
}
