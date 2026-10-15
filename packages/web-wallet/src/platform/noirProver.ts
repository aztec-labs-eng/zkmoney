/** Proves a plain Noir circuit in the browser, on bb.js UltraHonk's default verifier target. */
import initACVM, { compressWitness, executeCircuit } from "@aztec/noir-acvm_js/web/acvm_js.js"
import initABI, { abiEncode } from "@aztec/noir-noirc_abi/web/noirc_abi_wasm.js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

export interface NoirCircuit {
  bytecode: string
  abi: unknown
}

let wasmReady: Promise<void> | null = null
function initWasm(): Promise<void> {
  wasmReady ??= Promise.all([initACVM(), initABI()]).then(() => undefined)
  return wasmReady
}

/** A proof's laps, each reported with the ms since the proof started. */
export type NoirProofLap = "wasm" | "witness" | "backend" | "proof"

export async function proveNoirCircuit(
  circuit: NoirCircuit,
  inputs: Record<string, unknown>,
  label: string,
  onLap?: (lap: NoirProofLap, ms: number) => void,
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  const started = performance.now()
  await initWasm()
  const lap = (name: NoirProofLap) => {
    const ms = Math.round(performance.now() - started)
    onLap?.(name, ms)
    return ms
  }
  const step = (name: NoirProofLap, text: string) =>
    console.log(`[${label}] ${text} +${lap(name)}ms`)
  step("wasm", "wasm ready")
  const witnessMap = abiEncode(circuit.abi as never, inputs as never)
  const bytecode = Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))
  const solved = await executeCircuit(bytecode, witnessMap, () => {
    throw new Error(`${label} has no oracles — a foreign call means the wrong circuit`)
  })
  step("witness", "witness solved")
  const api = await Barretenberg.new({})
  try {
    const backend = new UltraHonkBackend(circuit.bytecode, api)
    step("backend", "backend ready")
    const result = await backend.generateProof(compressWitness(solved))
    console.log(`[${label}] proof in ${lap("proof")}ms`)
    return result
  } finally {
    await api.destroy().catch(() => {})
  }
}
