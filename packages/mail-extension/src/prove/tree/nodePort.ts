/**
 * A `ProvingPort` over the Node build of bb.js.
 *
 * What the proving service and the node tests prove through. The browser port is `bbPort.ts` and
 * shares every line above this interface; only the backend differs, which is the point of the
 * interface. Never imported by the extension's own bundles.
 */

import { cpus } from "node:os"
import { fileURLToPath } from "node:url"
import {
  Barretenberg,
  deflattenFields,
  UltraHonkBackend,
  UltraHonkVerifierBackend,
} from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"
import { CIRCUITS, readCircuit, type Circuit } from "../../../circuitSource"
import { LEAF_TARGET, VKEY_SIZE } from "./constants"
import { flattenFields, flattenReturn, keyCommitment } from "./field"
import type { CircuitId, ProvedCircuit, ProvingPort, VerificationKey } from "./port"

/**
 * The circuits root, which is what `readCircuit` takes: each entry names its own directory under it.
 * Overridable so a run can pin a snapshot while another lane recompiles the leaves underneath it.
 */
export const CIRCUITS_DIR =
  process.env.INVOICE_TREE_DIR ??
  fileURLToPath(new URL("../../../../contracts/circuits/", import.meta.url))

/** The same two places the build reads, in the same order, so both prove the same circuit. */
export function readArtifact(circuit: CircuitId) {
  return readArtifactFrom(CIRCUITS_DIR, circuit)
}

/** Circuits the port would fail to load, by name. A service checks before it takes a job. */
export function missingCircuits(circuitsDir: string = CIRCUITS_DIR): Circuit[] {
  return (Object.keys(CIRCUITS) as Circuit[]).filter(
    (circuit) => circuit !== "payout" && readCircuit(circuitsDir, circuit) === null,
  )
}

function readArtifactFrom(circuitsDir: string, circuit: CircuitId) {
  const found = readCircuit(circuitsDir, circuit)
  if (!found) throw new Error(`${circuit} is neither compiled nor committed under ${circuitsDir}`)
  return JSON.parse(found.json.toString("utf8"))
}

/**
 * Measured on a 192-core host over one interior leaf: 14.5 s at every core, 8.8 s at 128. Past
 * this the threads contend for the wasm heap rather than share the work.
 */
const MAX_THREADS = 128

interface Abi {
  return_type?: { abi_type: unknown } | null
}

export interface NodePortOptions {
  log?: (message: string) => void
  threads?: number
  /** Overrides `CIRCUITS_DIR`. */
  circuitsDir?: string
}

export async function createNodePort(
  options: NodePortOptions | ((m: string) => void) = {},
): Promise<ProvingPort> {
  const {
    log = () => {},
    threads,
    circuitsDir,
  } = typeof options === "function" ? { log: options } : options
  const api = await Barretenberg.new({ threads: threads ?? Math.min(cpus().length, MAX_THREADS) })
  const verifier = new UltraHonkVerifierBackend(api)
  const loaded = new Map<CircuitId, { noir: Noir; backend: UltraHonkBackend; abi: Abi }>()
  const keys = new Map<CircuitId, Promise<VerificationKey>>()
  const keyBytes = new Map<CircuitId, Promise<Uint8Array>>()

  const load = (circuit: CircuitId) => {
    const existing = loaded.get(circuit)
    if (existing) return existing
    const artifact = circuitsDir ? readArtifactFrom(circuitsDir, circuit) : readArtifact(circuit)
    const entry = {
      noir: new Noir(artifact),
      backend: new UltraHonkBackend(artifact.bytecode, api),
      abi: artifact.abi as Abi,
    }
    loaded.set(circuit, entry)
    return entry
  }

  // Computing a key costs as much as a small proof, and bb.js recomputes it inside every
  // `verifyProof`, so the bytes are made once per circuit and every verification takes them.
  const bytesOf = (circuit: CircuitId): Promise<Uint8Array> => {
    let pending = keyBytes.get(circuit)
    if (!pending) {
      pending = load(circuit).backend.getVerificationKey({ verifierTarget: LEAF_TARGET })
      keyBytes.set(circuit, pending)
    }
    return pending
  }

  return {
    vk(circuit) {
      let pending = keys.get(circuit)
      if (!pending) {
        pending = (async () => {
          const fields = deflattenFields(await bytesOf(circuit))
          if (fields.length !== VKEY_SIZE) {
            throw new Error(`${circuit} vk is ${fields.length} fields, expected ${VKEY_SIZE}`)
          }
          const key = { fields, hash: await keyCommitment(api, fields) }
          log(`vk ${circuit} = ${key.hash}`)
          return key
        })()
        keys.set(circuit, pending)
      }
      return pending
    },
    async prove(circuit, inputs, hooks): Promise<ProvedCircuit> {
      const { noir, backend, abi } = load(circuit)
      const executeStart = Date.now()
      const { witness, returnValue } = await noir.execute(inputs as never)
      const executeMs = Date.now() - executeStart
      hooks?.onSolved?.(flattenReturn(abi.return_type?.abi_type, returnValue))
      const proveStart = Date.now()
      const proof = await backend.generateProof(witness, { verifierTarget: LEAF_TARGET })
      const proveMs = Date.now() - proveStart
      log(`${circuit}: execute ${executeMs}ms prove ${proveMs}ms`)
      return {
        publicInputs: proof.publicInputs,
        proofFields: deflattenFields(proof.proof),
        executeMs,
        proveMs,
      }
    },
    async verify(circuit, proof) {
      return verifier.verifyProof(
        {
          proof: flattenFields(proof.proofFields),
          publicInputs: proof.publicInputs,
          verificationKey: await bytesOf(circuit),
        },
        { verifierTarget: LEAF_TARGET },
      )
    },
    async dispose() {
      await api.destroy()
    },
  }
}
