/** Proves a plain Noir circuit in the browser, on bb.js UltraHonk. */
import initACVM, {
  compressWitness,
  executeCircuit,
  type ExecutionError,
} from "@aztec-foundation/noir-acvm_js/web/acvm_js.js"
import initABI, {
  abiDecodeError,
  abiEncode,
} from "@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js"
import { UltraHonkBackend } from "@aztec-foundation/bb.js"
import type { Barretenberg, VerifierTarget } from "@aztec-foundation/bb.js"
import { WalletError } from "@obsidion/core/errors"

export interface NoirCircuit {
  bytecode: string
  abi: unknown
}

/** Starts the witness wasm. The page keeps one start; a worker starts it per proof. */
export const initNoirWasm = (): Promise<void> =>
  Promise.all([initACVM(), initABI()]).then(() => undefined)

/** The witness wasm a proof waits for. */
export type NoirWasm = () => Promise<void>

/**
 * bb.js's instance a proof runs on, which its front starts with its own options: the page's
 * instance, which its PXE prover shares, or a worker's. Every call gives the instance the first
 * call started, and the prover never destroys it.
 */
export type NoirBackend = () => Promise<Barretenberg>

/** A proof's laps, each reported with the ms since the proof started. */
export type NoirProofLap = "wasm" | "witness" | "backend" | "proof"
type OnLap = (lap: NoirProofLap, ms: number) => void

/** Starts the witness wasm and the proving backend, so a later proof finds both ready. */
export function warmNoirProver(wasm: NoirWasm, backend: NoirBackend): Promise<void> {
  return Promise.all([wasm(), backend()]).then(() => undefined)
}

/** A failed assert as the circuit's own message, when its ABI names one; else the error as thrown. */
function circuitError(circuit: NoirCircuit, err: unknown): unknown {
  const payload = (err as ExecutionError | undefined)?.rawAssertionPayload
  if (!payload) return err
  try {
    const message: unknown = abiDecodeError(circuit.abi as never, payload)
    return typeof message === "string"
      ? new WalletError("prover.assertionFailed", message, { cause: err })
      : err
  } catch {
    return err
  }
}

/** `now` times the proof's laps: the page's clock, or a worker's own. */
export async function proveNoirCircuit(
  circuit: NoirCircuit,
  inputs: Record<string, unknown>,
  label: string,
  {
    wasm,
    backend,
    now,
    onLap,
    verifierTarget,
  }: {
    wasm: NoirWasm
    backend: NoirBackend
    now: () => number
    onLap?: OnLap
    verifierTarget?: VerifierTarget
  },
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  const started = now()
  await wasm()
  const lap = (name: NoirProofLap) => {
    const ms = Math.round(now() - started)
    onLap?.(name, ms)
    return ms
  }
  const step = (name: NoirProofLap, text: string) =>
    console.log(`[${label}] ${text} +${lap(name)}ms`)
  step("wasm", "wasm ready")
  const witnessMap = abiEncode(circuit.abi as never, inputs as never)
  const bytecode = Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))
  const solved = await executeCircuit(bytecode, witnessMap, () => {
    throw new WalletError(
      "invariant",
      `${label} has no oracles — a foreign call means the wrong circuit`,
    )
  }).catch((err: unknown) => {
    throw circuitError(circuit, err)
  })
  step("witness", "witness solved")
  const honk = new UltraHonkBackend(circuit.bytecode, await backend())
  step("backend", "backend ready")
  const result = await honk.generateProof(compressWitness(solved), { verifierTarget })
  console.log(`[${label}] proof in ${lap("proof")}ms`)
  return result
}
