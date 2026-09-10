/**
 * A `ProvingPort` over the Node build of bb.js.
 *
 * Exists so the leaf side's logic — the plan, the SHA chain, the claim codec, the seam rules — can
 * be exercised without a browser. The browser port is `src/prove/tree/bbPort.ts` and shares every
 * line above this interface; only the backend differs, which is the point of the interface.
 */

import { fileURLToPath } from "node:url"
import { Barretenberg, deflattenFields, UltraHonkBackend } from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"
import { readCircuit } from "../../circuitSource"
import { LEAF_TARGET, VKEY_SIZE } from "../../src/prove/tree/constants"
import { flattenFields, keyCommitment } from "../../src/prove/tree/field"
import type {
  CircuitId,
  ProvedCircuit,
  ProvingPort,
  VerificationKey,
} from "../../src/prove/tree/port"

/**
 * The circuits root, which is what `readCircuit` takes: each entry names its own directory under it.
 * Overridable so a run can pin a snapshot while another lane recompiles the leaves underneath it.
 */
export const CIRCUITS_DIR =
  process.env.INVOICE_TREE_DIR ??
  fileURLToPath(new URL("../../../contracts/circuits/", import.meta.url))

/** The same two places the build reads, in the same order, so both prove the same circuit. */
export function readArtifact(circuit: CircuitId) {
  const found = readCircuit(CIRCUITS_DIR, circuit)
  if (!found) throw new Error(`${circuit} is neither compiled nor committed under ${CIRCUITS_DIR}`)
  return JSON.parse(found.json.toString("utf8"))
}

export async function createNodePort(log: (m: string) => void = () => {}): Promise<ProvingPort> {
  const api = await Barretenberg.new({})
  const loaded = new Map<CircuitId, { noir: Noir; backend: UltraHonkBackend }>()
  const keys = new Map<CircuitId, VerificationKey>()

  const load = (circuit: CircuitId) => {
    const existing = loaded.get(circuit)
    if (existing) return existing
    const artifact = readArtifact(circuit)
    const entry = {
      noir: new Noir(artifact),
      backend: new UltraHonkBackend(artifact.bytecode, api),
    }
    loaded.set(circuit, entry)
    return entry
  }

  return {
    async vk(circuit) {
      const cached = keys.get(circuit)
      if (cached) return cached
      const { vkAsFields } = await load(circuit).backend.generateRecursiveProofArtifacts(
        new Uint8Array(0),
        0,
        { verifierTarget: LEAF_TARGET },
      )
      if (vkAsFields.length !== VKEY_SIZE) {
        throw new Error(`${circuit} vk is ${vkAsFields.length} fields, expected ${VKEY_SIZE}`)
      }
      const key = { fields: vkAsFields, hash: await keyCommitment(api, vkAsFields) }
      keys.set(circuit, key)
      log(`vk ${circuit} = ${key.hash}`)
      return key
    },
    async prove(circuit, inputs): Promise<ProvedCircuit> {
      const { noir, backend } = load(circuit)
      const executeStart = Date.now()
      const { witness } = await noir.execute(inputs as never)
      const executeMs = Date.now() - executeStart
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
      return load(circuit).backend.verifyProof(
        { proof: flattenFields(proof.proofFields), publicInputs: proof.publicInputs },
        { verifierTarget: LEAF_TARGET },
      )
    },
    async dispose() {
      await api.destroy()
    },
  }
}
