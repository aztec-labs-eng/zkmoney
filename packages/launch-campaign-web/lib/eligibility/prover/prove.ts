// Environment-agnostic UltraHonk proving + verification over the eligibility circuit. Runs in the
// browser Web Worker (proving), the server (verification), and tests (both). Witness generation
// uses Noir's ACVM; proving/verification use bb.js.

import { hexToBytes, toHex, type Hex } from "viem"
import { Noir, type CompiledCircuit, type InputMap } from "@noir-lang/noir_js"
import circuit from "../circuit/eligibility.json"
import { getBackend } from "./backend"

const compiled = circuit as unknown as CompiledCircuit

export interface RawProof {
  /** UltraHonk proof bytes, hex-encoded for transport. */
  proof: Hex
  /** Ordered public-input field strings, as bb.js emits them. */
  publicInputs: string[]
}

/** Execute the circuit on `inputs` and produce an UltraHonk proof. */
export async function proveEligibility(inputs: InputMap): Promise<RawProof> {
  const { witness } = await new Noir(compiled).execute(inputs)
  const backend = await getBackend()
  const { proof, publicInputs } = await backend.generateProof(witness)
  return { proof: toHex(proof), publicInputs }
}

/** Verify an UltraHonk proof against the given public inputs. */
export async function verifyEligibilityProof(proof: Hex, publicInputs: string[]): Promise<boolean> {
  const backend = await getBackend()
  return backend.verifyProof({ proof: hexToBytes(proof), publicInputs })
}
