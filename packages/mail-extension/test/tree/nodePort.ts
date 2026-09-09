/**
 * A `ProvingPort` over the Node build of bb.js.
 *
 * Exists so the tree's logic — the plan, the SHA chain, the claim codec, the fold rules — can be
 * exercised without a browser. The browser port is `src/prove/tree/bbPort.ts` and shares every line
 * above this interface; only the backend differs, which is the point of the interface.
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Barretenberg, deflattenFields, UltraHonkBackend } from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"
import { CHILD_TARGET, ROOT_TARGET, VKEY_SIZE } from "../../src/prove/tree/constants"
import { flattenFields } from "../../src/prove/tree/field"
import type {
  CircuitId,
  ProvedCircuit,
  ProvingPort,
  VerificationKey,
} from "../../src/prove/tree/port"

const CIRCUITS: Record<CircuitId, string> = {
  leaf: "leaf/target/invoice_leaf.json",
  leafFinal: "leaf_final/target/invoice_leaf_final.json",
  node: "node/target/invoice_node.json",
  root: "root/target/invoice_root.json",
}

/** Overridable so a run can pin a snapshot while another lane recompiles the tree underneath it. */
export const TREE_DIR =
  process.env.INVOICE_TREE_DIR ??
  fileURLToPath(new URL("../../../contracts/circuits/invoiceTree/", import.meta.url))

export function readArtifact(circuit: CircuitId) {
  return JSON.parse(readFileSync(`${TREE_DIR.replace(/\/?$/, "/")}${CIRCUITS[circuit]}`, "utf8"))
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

  const target = (circuit: CircuitId) => (circuit === "root" ? ROOT_TARGET : CHILD_TARGET)

  return {
    async vk(circuit) {
      const cached = keys.get(circuit)
      if (cached) return cached
      const { vkAsFields, vkHash } = await load(circuit).backend.generateRecursiveProofArtifacts(
        new Uint8Array(0),
        0,
        { verifierTarget: target(circuit) },
      )
      if (vkAsFields.length !== VKEY_SIZE) {
        throw new Error(`${circuit} vk is ${vkAsFields.length} fields, expected ${VKEY_SIZE}`)
      }
      const key = { fields: vkAsFields, hash: vkHash }
      keys.set(circuit, key)
      log(`vk ${circuit} = ${vkHash}`)
      return key
    },
    async prove(circuit, inputs): Promise<ProvedCircuit> {
      const { noir, backend } = load(circuit)
      const executeStart = Date.now()
      const { witness } = await noir.execute(inputs as never)
      const executeMs = Date.now() - executeStart
      const proveStart = Date.now()
      const proof = await backend.generateProof(witness, { verifierTarget: target(circuit) })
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
        { verifierTarget: target(circuit) },
      )
    },
    async dispose() {
      await api.destroy()
    },
  }
}
