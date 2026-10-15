/** Proves a plain Noir circuit in the browser, on bb.js UltraHonk's default verifier target. */
import initACVM, { compressWitness, executeCircuit } from "@aztec/noir-acvm_js/web/acvm_js.js"
import initABI, { abiEncode } from "@aztec/noir-noirc_abi/web/noirc_abi_wasm.js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import { createLogger } from "@aztec/foundation/log"

export interface NoirCircuit {
  bytecode: string
  abi: unknown
}

let wasmReady: Promise<void> | null = null
/** A failed init is not kept, so a warm-up that failed leaves the proof its own attempt. */
function initWasm(): Promise<void> {
  if (!wasmReady) {
    const ready = Promise.all([initACVM(), initABI()]).then(() => undefined)
    ready.catch(() => {
      if (wasmReady === ready) wasmReady = null
    })
    wasmReady = ready
  }
  return wasmReady
}

/**
 * bb.js's page-wide instance, the one the PXE's ClientIVC prover takes too, so the wasm module, its
 * worker pool and the reference string load once. It outlives every proof. The logger is the one
 * the PXE's prover would pass, so its thread-count line still prints.
 */
export function proverBackend(): Promise<Barretenberg> {
  return Barretenberg.initSingleton({ logger: createLogger("pxe:prover").verbose })
}

/** Starts the witness wasm and the proving backend, so a later proof finds both ready. */
export function warmNoirProver(): Promise<void> {
  return Promise.all([initWasm(), proverBackend()]).then(() => undefined)
}

export async function proveNoirCircuit(
  circuit: NoirCircuit,
  inputs: Record<string, unknown>,
  label: string,
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  const started = performance.now()
  await initWasm()
  const step = (name: string) =>
    console.log(`[${label}] ${name} +${Math.round(performance.now() - started)}ms`)
  step("wasm ready")
  const witnessMap = abiEncode(circuit.abi as never, inputs as never)
  const bytecode = Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))
  const solved = await executeCircuit(bytecode, witnessMap, () => {
    throw new Error(`${label} has no oracles — a foreign call means the wrong circuit`)
  })
  step("witness solved")
  const backend = new UltraHonkBackend(circuit.bytecode, await proverBackend())
  step("backend ready")
  const result = await backend.generateProof(compressWitness(solved))
  console.log(`[${label}] proof in ${Math.round(performance.now() - started)}ms`)
  return result
}
