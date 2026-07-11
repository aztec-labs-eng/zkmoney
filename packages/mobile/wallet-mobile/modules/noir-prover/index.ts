/**
 * noir-prover — Noir UltraHonk proof generation via BBRN (Barretenberg React Native).
 *
 * Replaces the old Swoir-backed NoirModule with the native Rust bb API:
 *   1. ABI encode JSON inputs → initial WitnessMap (via noirc_abi_rn)
 *   2. Execute circuit → binary witness (via acvm_rn_js executeProtocolCircuit)
 *   3. Prove with UltraHonk → proof (via BBRN circuitProve)
 *
 * Uses executeProtocolCircuit which returns binary witness directly from Rust,
 * avoiding the 360k-entry JS Map that exceeds Hermes' property limit.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { abiEncode } from "@aztec/noir-noirc_abi"
import { executeProtocolCircuit } from "@aztec/noir-acvm_js"
import { BarretenbergNative, Crs } from "@aztec/bb.js"
import { unpack } from "msgpackr"

// Lazily initialized singleton
let bbInstance: BarretenbergNative | null = null
let srsInitialized = false
async function getBB(): Promise<BarretenbergNative> {
  if (!bbInstance) {
    bbInstance = await BarretenbergNative.initSingleton()
  }
  if (!srsInitialized) {
    await Crs.new(2 ** 20, undefined, bbInstance)
    srsInitialized = true
  }
  return bbInstance
}

// ============================================================================
// Types
// ============================================================================

export interface PackagedCircuit {
  abi: {
    parameters: Parameter[]
  }
  bytecode: string // base64-encoded gzipped ACIR bytecode
  size?: number
  [key: string]: any
}

export interface Parameter {
  name: string
  type: ParameterType
  visibility: "private" | "public"
}

export interface ParameterType {
  kind: "field" | "array" | "string" | "struct" | "integer" | "boolean"
  length?: number
  type?: ParameterType
  fields?: Parameter[]
}

export interface ProofResult {
  proof: Fr[]
  publicInputs: Fr[]
  vkBytes: Uint8Array
}

// ============================================================================
// Circuit cache (replaces setupCircuit/clearCircuit lifecycle)
// ============================================================================

interface CachedCircuit {
  manifest: PackagedCircuit
  bytecode: Uint8Array
}

const circuitCache = new Map<string, CachedCircuit>()
let nextId = 0

function base64ToUint8Array(base64: string): Uint8Array {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i)
  }
  return bytes
}

// ============================================================================
// Proof queue (prevent concurrent proof generation)
// ============================================================================

let proofQueue: Promise<void> = Promise.resolve()

const enqueueProof = <T>(task: () => Promise<T>): Promise<T> => {
  const run = proofQueue.then(() => task())
  proofQueue = run.then(
    () => {},
    () => {},
  )
  return run
}

// ============================================================================
// Public API (matches old NoirModule interface)
// ============================================================================

/**
 * Deserialize a circuit from the JSON manifest.
 * Decodes the base64 bytecode and caches it for later use.
 *
 * @param circuit The packaged circuit manifest (with base64 bytecode)
 * @param _lowMemoryMode Ignored (kept for API compat)
 * @returns The circuit ID
 */
export async function setupCircuit(
  circuit: PackagedCircuit,
  _lowMemoryMode: boolean = false,
): Promise<string> {
  const id = `circuit_${nextId++}`
  const bytecode = base64ToUint8Array(circuit.bytecode)
  circuitCache.set(id, { manifest: circuit, bytecode })
  return id
}

/**
 * Generate an UltraHonk proof for the given inputs and circuit.
 *
 * @param inputs The JSON inputs to the circuit
 * @param circuitId The ID of a previously set up circuit
 * @param _vk Verification key (unused — BBRN derives VK during proving)
 * @returns Structured proof result with proof fields, public inputs, and VK bytes
 */
export async function generateProof(
  inputs: { [key: string]: any },
  circuitId: string,
  _vk: string,
): Promise<ProofResult> {
  const cached = circuitCache.get(circuitId)
  if (!cached) {
    throw new Error(`Circuit ${circuitId} not found. Call setupCircuit() first.`)
  }

  return enqueueProof(async () => {
    // 1. ABI encode inputs → initial witness
    const initialWitness = await abiEncode(cached.manifest.abi, inputs)

    // 2. Execute circuit via protocol path (returns binary witness directly from Rust,
    //    avoiding 360k-entry JS Map which exceeds Hermes property limit)
    const witnessPairs = Array.from(initialWitness.entries())
    const { witnessBinary } = await executeProtocolCircuit(cached.bytecode, witnessPairs)

    // 3. Prove with BBRN (accepts binary witness — converted to WitnessStack in Rust)
    const bb = await getBB()
    const resultBinary = await bb.circuitProve(cached.bytecode, witnessBinary)

    // 4. Decode msgpack CircuitProveResponse
    //    rmp_serde::to_vec serializes as positional tuple: [public_inputs, proof, vk]
    //    where vk = [bytes, fields, hash]
    //    Each of public_inputs/proof is an array of 32-byte Uint8Arrays (field elements)
    const decoded = unpack(resultBinary)

    // Handle both positional (tuple) and named (map) msgpack formats
    let proofFields: Uint8Array[]
    let publicInputFields: Uint8Array[]
    let vkBytes: Uint8Array

    if (Array.isArray(decoded)) {
      // Positional: [public_inputs, proof, vk] where vk = [bytes, fields, hash]
      publicInputFields = decoded[0] as Uint8Array[]
      proofFields = decoded[1] as Uint8Array[]
      const vk = decoded[2] as any[]
      vkBytes = vk[0] as Uint8Array
    } else {
      // Named: { public_inputs, proof, vk: { bytes, fields, hash } }
      publicInputFields = decoded.public_inputs
      proofFields = decoded.proof
      vkBytes = decoded.vk.bytes
    }

    const proof = proofFields.map((bytes: Uint8Array) => Fr.fromBuffer(Buffer.from(bytes)))
    const publicInputs = publicInputFields.map((bytes: Uint8Array) =>
      Fr.fromBuffer(Buffer.from(bytes)),
    )

    // v5 proving smoke (throwaway): dump the ultra-honk proof for off-device bb.js WASM verify
    // (packages/sdk/scripts/v5-ultrahonk-{sink,verify}). Fire-and-forget; no-op if the sink is down.
    const sinkUrl = (globalThis as any).__ULTRAHONK_SINK_URL as string | undefined
    if (sinkUrl) {
      try {
        const flat = new Uint8Array(proofFields.length * 32)
        proofFields.forEach((f, i) => flat.set(f, i * 32))
        const body = JSON.stringify({
          numProofFields: proofFields.length,
          numPublicInputs: publicInputFields.length,
          proofB64: Buffer.from(flat).toString("base64"),
          publicInputsHex: publicInputs.map((f) => f.toString()),
          vkB64: Buffer.from(vkBytes).toString("base64"),
        })
        console.log(`[UltraHonkDump] posting ${proofFields.length} proof fields -> ${sinkUrl}`)
        void fetch(sinkUrl, { method: "POST", headers: { "content-type": "application/json" }, body })
          .then(() => console.log(`[UltraHonkDump] posted ${proofFields.length} proof fields to sink`))
          .catch((e) => console.log(`[UltraHonkDump] sink post failed: ${e}`))
      } catch (e) {
        console.log(`[UltraHonkDump] encode failed: ${e}`)
      }
    }

    return { proof, publicInputs, vkBytes }
  })
}

/**
 * Remove a previously set up circuit from memory.
 */
export async function clearCircuit(circuitId: string) {
  circuitCache.delete(circuitId)
}

/**
 * Remove all previously set up circuits from memory.
 */
export async function clearAllCircuits() {
  circuitCache.clear()
}
