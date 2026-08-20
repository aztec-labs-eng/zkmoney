// Environment-agnostic UltraHonk proving over the eligibility circuit. Runs in the browser Web
// Worker and tests. Witness generation uses Noir's ACVM; proving uses bb.js. Verification lives
// in verify.ts so the server never imports the @noir-lang WASM packages.

import { toHex, type Hex } from "viem"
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
