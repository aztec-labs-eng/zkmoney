// ============================================================================
// Type Exports (matching @noir-lang/acvm_js API)
// ============================================================================

import { NativeModules } from "react-native"
import { unpack } from "msgpackr" // Fast MessagePack for JSI

// ============================================================================
// Binary Witness Format (10-20x faster than unpacking hex strings!)
// ============================================================================

/**
 * Decode binary witness format to WitnessMap
 * Format: 4 bytes (big-endian u32 index) + 32 bytes (field element)
 */
function decodeBinaryWitness(binary: Uint8Array): Array<[number, string]> {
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

// Binary-optimized protocol circuit result (no hex conversion!)
export type ProtocolCircuitResultBinary = {
  witnessBinary: Uint8Array
  durationMs: number
}

// ============================================================================
// JSI Native Module (Zero-copy ArrayBuffer communication)
// ============================================================================

// JSI module installed on globalThis by native
export interface ACVMRNJSI {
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

/**
 * Resolve the native ACVM handle for a generation. Default is the single-runtime
 * global `__acvmnative`; the dual-generation runtime installs `__acvmnativeV4` /
 * `__acvmnativeV5` and the simulator injects the matching one. Returns undefined
 * if that generation's native fork isn't installed.
 */
export function resolveAcvmNative(globalName: string = "__acvmnative"): ACVMRNJSI | undefined {
  return (globalThis as any)[globalName] as ACVMRNJSI | undefined
}

// Install JSI bindings at module load time. Each installed module writes its own
// global: ACVMRN → __acvmnative (single-runtime default), ACVMRNV4/V5 →
// __acvmnativeV4/V5 (dual-runtime). Only the modules actually linked into this
// binary are present; the rest are absent and skipped.
for (const name of ["ACVMRN", "ACVMRNV4", "ACVMRNV5"]) {
  try {
    const mod = (NativeModules as any)[name] as { install?: () => boolean } | undefined
    if (mod && typeof mod.install === "function") {
      const success = mod.install()
      console.log(`[acvm_rn_js] 🔧 ${name}.install() returned:`, success)
    }
  } catch (error) {
    console.error(`[acvm_rn_js] ❌ Error installing ${name}:`, error)
  }
}

const jsi = (globalThis as any).__acvmnative as ACVMRNJSI | undefined
const hasJSI = typeof jsi?.executeProtocolCircuit === "function"

if (hasJSI) {
  console.log("[acvm_rn_js] ✅ JSI fast-path available (zero-copy ArrayBuffer)")
} else {
  console.error("[acvm_rn_js] ❌ JSI not available - circuit execution will fail")
  console.error("[acvm_rn_js]    Check native logs for JSI installation errors")
}

// Ambient generation handle for callers that can't inject one (noir_js's
// executeProgram). Mirrors setNoircGeneration; the generation toolchain sets it
// at boot. Default is the single-runtime global (absent in dual-fork builds).
let ambientJsi: ACVMRNJSI | undefined = jsi

export function setAcvmGeneration(globalName: string): void {
  ambientJsi = resolveAcvmNative(globalName)
}

// ============================================================================
// Error Construction
// ============================================================================

/**
 * Parse a rejection value from the JSI bridge and construct an ExecutionError
 * with rawAssertionPayload if available.
 */
function createExecutionError(rejection: unknown): ExecutionError {
  // Check for structured error from ObjC++ bridge (has __circuitErrorJson property)
  if (
    typeof rejection === "object" &&
    rejection !== null &&
    "__circuitErrorJson" in rejection &&
    typeof (rejection as any).__circuitErrorJson === "string"
  ) {
    try {
      const detail = JSON.parse((rejection as any).__circuitErrorJson) as {
        message: string
        rawAssertionPayload?: RawAssertionPayload
      }
      const err = new Error(detail.message) as ExecutionError
      if (detail.rawAssertionPayload) {
        err.rawAssertionPayload = detail.rawAssertionPayload
      }
      return err
    } catch {
      // JSON parse failed — fall through
    }
  }

  // Fallback: generic error
  const msg =
    rejection instanceof Error
      ? rejection.message
      : typeof rejection === "string"
        ? rejection
        : "Circuit execution failed"
  return new Error(msg) as ExecutionError
}

// ============================================================================
// Main Execution Functions
// ============================================================================

export async function beginExecuteUserCircuit(
  acirBytes: Uint8Array,
  witness: Array<[number, string]>,
  handle?: ACVMRNJSI,
): Promise<BeginOrResumeResult> {
  const j = handle ?? ambientJsi
  if (typeof j?.beginExecuteUserCircuit !== "function") {
    throw new Error("JSI not available - cannot execute circuit")
  }

  // JSI fast-path: Zero-copy ArrayBuffer + MessagePack
  const { buffer, byteOffset, byteLength } = acirBytes
  const acirAB = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer

  let resultAB: ArrayBuffer
  try {
    resultAB = await j.beginExecuteUserCircuit(acirAB, witness)
  } catch (rejection) {
    throw createExecutionError(rejection)
  }

  if (!resultAB) {
    throw new Error("JSI returned undefined result")
  }

  // Decode MessagePack result
  const result = unpack(new Uint8Array(resultAB)) as BeginOrResumeResultRust

  // If done, decode binary witness
  if (result.done && "partialWitnessBinary" in result) {
    const partialWitness = decodeBinaryWitness(result.partialWitnessBinary)

    // Replace binary with decoded array for backward compatibility
    return {
      done: true,
      partialWitness,
      returnWitness: result.returnWitness,
    }
  }

  return result as BeginOrResumeResult
}

export async function resumeExecuteUserCircuit(
  token: string,
  responses: any[][],
  handle?: ACVMRNJSI,
): Promise<BeginOrResumeResult> {
  const j = handle ?? ambientJsi
  if (typeof j?.resumeExecuteUserCircuit !== "function") {
    throw new Error("JSI not available - cannot execute circuit")
  }

  let resultAB: ArrayBuffer
  try {
    resultAB = await j.resumeExecuteUserCircuit(token, responses)
  } catch (rejection) {
    throw createExecutionError(rejection)
  }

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
  handle?: ACVMRNJSI,
): Promise<ProtocolCircuitResultBinary> {
  const j = handle ?? ambientJsi
  if (typeof j?.executeProtocolCircuit !== "function") {
    throw new Error("JSI not available - cannot execute circuit")
  }

  const t_prep = performance.now()
  const { buffer, byteOffset, byteLength } = acirBytes
  const acirAB = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer

  const t_jsi = performance.now()
  const resultAB = await j.executeProtocolCircuit(acirAB, witness)
  const jsi_ms = performance.now() - t_jsi

  const t_unpack = performance.now()
  const packed = unpack(new Uint8Array(resultAB)) as {
    witnessBinary: Uint8Array
    durationMs: number
  }
  const unpack_ms = performance.now() - t_unpack

  // console.log(
  //   `[executeProtocolCircuit] ⚡ jsi=${jsi_ms.toFixed(1)}ms unpack=${unpack_ms.toFixed(1)}ms total=${(performance.now() - t_prep).toFixed(1)}ms (binary witness: ${packed.witnessBinary.length} bytes)`,
  // )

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
  initialWitness: Map<number, string> | Promise<Map<number, string>>,
  foreignCallHandler: ForeignCallHandler,
  handle?: ACVMRNJSI,
): Promise<Map<number, string>> {
  // Upstream abiEncode is sync WASM, so noir_js passes its result un-awaited;
  // our JSI abiEncode is async — accept the promise (no-op for a plain Map).
  const witnessPairs = Array.from((await initialWitness).entries())
  let res = await beginExecuteUserCircuit(program, witnessPairs, handle)

  while (!res.done) {
    const responses: ForeignCallOutput[] = []
    for (const request of res.requests) {
      const response = await foreignCallHandler(request.name, request.args)
      responses.push(...response)
    }
    res = await resumeExecuteUserCircuit(res.token, responses as any, handle)
  }

  return new Map(res.partialWitness)
}

/** WitnessStack entry — noir_js's `Noir.execute` reads `stack[0].witness`. */
export type WitnessStackEntry = { index: number; witness: WitnessMap }

/**
 * `executeProgram` shim for noir_js: mobile standalone circuits are single-circuit
 * programs, so this is executeCircuit wrapped in a one-entry witness stack.
 */
export async function executeProgram(
  program: Uint8Array,
  initialWitness: WitnessMap | Promise<WitnessMap>,
  foreignCallHandler: ForeignCallHandler,
  handle?: ACVMRNJSI,
): Promise<WitnessStackEntry[]> {
  const witness = await executeCircuit(program, initialWitness, foreignCallHandler, handle)
  return [{ index: 0, witness }]
}

/**
 * Serialize a solved single-circuit witness stack to the flat binary the native bb
 * `circuitProve` consumes: (u32 BE index ‖ 32-byte BE field) per entry, ascending
 * index. Pairs with the mobile UltraHonkBackend — NOT upstream's gzipped bincode.
 */
export function compressWitnessStack(stack: WitnessStackEntry[]): Uint8Array {
  if (stack.length !== 1 || !stack[0]?.witness) {
    throw new Error(`compressWitnessStack: expected a single-circuit stack, got ${stack.length}`)
  }
  const entries = Array.from(stack[0].witness.entries()).sort((a, b) => a[0] - b[0])
  const out = new Uint8Array(entries.length * 36)
  const view = new DataView(out.buffer)
  entries.forEach(([index, hex], i) => {
    view.setUint32(i * 36, index)
    const h = hex.replace(/^0x/, "").padStart(64, "0")
    for (let j = 0; j < 32; j++) {
      out[i * 36 + 4 + j] = parseInt(h.slice(j * 2, j * 2 + 2), 16)
    }
  })
  return out
}

export async function executeCircuitWithReturnWitness(
  _acir: Buffer,
  _initialWitness: Map<number, string>,
  _cb: (name: string, args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>,
): Promise<{ solvedWitness: Map<number, string>; returnWitness: Map<number, string> }> {
  throw new Error("WASM ACVM not available on mobile build")
}

// ============================================================================
// Default Export (for compatibility with @noir-lang/acvm_js)
// ============================================================================

/**
 * No-op initialization function for compatibility with WASM version.
 * The native module is always available in React Native, so no initialization is needed.
 */
async function initACVM(): Promise<void> {
  // No-op: Native module is always available
  return Promise.resolve()
}

// Export as potentially undefined to match upstream behavior in Node.js environments
// This preserves the @ts-expect-error directive in WASMSimulator.init()
export default initACVM as typeof initACVM | undefined
