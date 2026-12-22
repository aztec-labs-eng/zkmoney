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

export const initNoirWasm = (): Promise<void> =>
  Promise.all([initACVM(), initABI()]).then(() => undefined)

export type NoirWasm = () => Promise<void>

export type NoirBackend = () => Promise<Barretenberg>

export type NoirProofLap = "wasm" | "witness" | "backend" | "proof"
type OnLap = (lap: NoirProofLap, ms: number) => void

export function warmNoirProver(wasm: NoirWasm, backend: NoirBackend): Promise<void> {
  return Promise.all([wasm(), backend()]).then(() => undefined)
}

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
