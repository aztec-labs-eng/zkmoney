/**
 * In-browser prover for the `sipa_user_resolution` circuit — the eligibility proof ClaimFPC's
 * `broadcast_sipa_with_proof` verifies recursively.
 *
 * Witness generation goes through the ACVM/noirc_abi WASM builds directly (the `web/` entrypoints;
 * the packages' default export is the Node build, which reaches for `fs`), and proving through
 * bb.js's UltraHonk on the `noir-recursive` target — the settings the FPC's `verify_proof_with_type`
 * expects. The vkey is NOT derived here: it is pinned in `@obsidion/core/constants` and hashed into
 * the FPC's immutable config, so deriving it would cost a second proving-length operation to
 * reproduce a value that must match the pin anyway.
 */
import initACVM, { compressWitness, executeCircuit } from "@aztec/noir-acvm_js/web/acvm_js.js"
import initABI, { abiEncode } from "@aztec/noir-noirc_abi/web/noirc_abi_wasm.js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  getSipaResolutionVkey,
  k1PointLimbs,
  toOnChainSipaResolutionProof,
  type SipaK1Point,
} from "@obsidion/sdk"

export interface SipaResolutionProofInputs {
  day: number
  nonce: number
  userPrivateKey: bigint
  userPublicKey: SipaK1Point
  resolverPublicKey: SipaK1Point
  userL2Address: AztecAddress
}

/** Wall-clock legs of one in-browser proof, milliseconds. */
export interface SipaResolutionTimings {
  /** ACVM + noirc_abi WASM instantiation. Only the first proof of a page pays it. */
  wasmInitMs: number
  /** Witness solving (`executeCircuit`). */
  witnessMs: number
  /** Barretenberg startup — thread pool + CRS. */
  backendInitMs: number
  /** UltraHonk proving proper. */
  proveMs: number
  totalMs: number
}

export interface SipaResolutionProof {
  proof: Fr[]
  vkey: Fr[]
  timings: SipaResolutionTimings
}

export interface SipaResolutionCircuit {
  bytecode: string
  abi: unknown
}

// Lazy: the compiled circuit is a ~3.7MB JSON — fetched on the first proof, not at page load.
let _circuit: Promise<SipaResolutionCircuit> | null = null

/** The compiled circuit's ABI + gzipped ACIR, as `nargo compile` emits them. */
export function getSipaResolutionCircuit(): Promise<SipaResolutionCircuit> {
  _circuit ??= import(
    "../../../../contracts/src/artifacts/target/sipa_user_resolution/sipa_user_resolution.json"
  ).then((m) => (m.default ?? m) as unknown as SipaResolutionCircuit)
  return _circuit
}

let wasmReady: Promise<void> | null = null

/** The WASM modules initialize once per page; concurrent callers share the same promise. */
function initWasm(): Promise<void> {
  wasmReady ??= Promise.all([initACVM(), initABI()]).then(() => undefined)
  return wasmReady
}

function hex128(value: bigint): string {
  return "0x" + value.toString(16).padStart(32, "0")
}

/** The circuit's K1Point input: 16-byte limbs, hex-encoded like every other Noir field input. */
function pointInput(point: SipaK1Point) {
  const { xLo, xHi, yLo, yHi } = k1PointLimbs(point)
  return {
    xhi: hex128(xHi.toBigInt()),
    xlo: hex128(xLo.toBigInt()),
    yhi: hex128(yHi.toBigInt()),
    ylo: hex128(yLo.toBigInt()),
  }
}

/** The circuit's `main` parameters as an ABI InputMap. Pure — pinned against the circuit itself. */
export function sipaResolutionInputMap(inputs: SipaResolutionProofInputs) {
  const mask = (1n << 128n) - 1n
  return {
    day: inputs.day,
    nonce: inputs.nonce,
    user_private_key: {
      scalar_hi: hex128(inputs.userPrivateKey >> 128n),
      scalar_lo: hex128(inputs.userPrivateKey & mask),
    },
    user_public_key: pointInput(inputs.userPublicKey),
    resolver_public_key: pointInput(inputs.resolverPublicKey),
    user_l2_address: { inner: inputs.userL2Address.toString() },
  }
}

export async function generateSipaResolutionProof(
  inputs: SipaResolutionProofInputs,
): Promise<SipaResolutionProof> {
  const started = performance.now()
  const lap = (from: number) => {
    const now = performance.now()
    return [Math.round(now - from), now] as const
  }

  const [circuit] = await Promise.all([getSipaResolutionCircuit(), initWasm()])
  const [wasmInitMs, afterWasm] = lap(started)

  const witnessMap = abiEncode(circuit.abi as never, sipaResolutionInputMap(inputs) as never)
  const bytecode = Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))
  const solved = await executeCircuit(bytecode, witnessMap, () => {
    throw new Error("sipa_user_resolution has no oracles — a foreign call means the wrong circuit")
  })
  const [witnessMs, afterWitness] = lap(afterWasm)

  const api = await Barretenberg.new({})
  try {
    const backend = new UltraHonkBackend(circuit.bytecode, api)
    const [backendInitMs, afterBackend] = lap(afterWitness)

    const { proof } = await backend.generateProof(compressWitness(solved), {
      verifierTarget: "noir-recursive",
    })
    const [proveMs] = lap(afterBackend)

    const fields: Fr[] = []
    for (let i = 0; i < proof.length; i += 32) {
      fields.push(Fr.fromBuffer(Buffer.from(proof.subarray(i, i + 32))))
    }
    const timings: SipaResolutionTimings = {
      wasmInitMs,
      witnessMs,
      backendInitMs,
      proveMs,
      totalMs: Math.round(performance.now() - started),
    }
    // Same shape as the sdk e2e's `[sipa-profile]` line so browser and Node numbers compare.
    // No vk leg: the vkey is pinned, and deriving it would cost about what proving does.
    console.log(
      `[sipa-profile] resolution proof: total ${timings.totalMs}ms ` +
        `(wasm-init ${wasmInitMs}ms, witness ${witnessMs}ms, ` +
        `bb-init ${backendInitMs}ms, prove ${proveMs}ms)`,
    )
    return { proof: toOnChainSipaResolutionProof(fields), vkey: getSipaResolutionVkey(), timings }
  } finally {
    await api.destroy().catch(() => {})
  }
}
