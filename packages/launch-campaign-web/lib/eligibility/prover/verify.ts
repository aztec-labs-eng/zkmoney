// Verification alone, split from prove.ts so the server (and its Lambda bundle) pulls only bb.js:
// the @noir-lang packages proving needs load their WASM at import time from package-relative
// paths, which a bundled serverless artifact cannot satisfy.

import { hexToBytes, type Hex } from "viem"
import { getBackend } from "./backend"

/** Verify an UltraHonk proof against the given public inputs. */
export async function verifyEligibilityProof(proof: Hex, publicInputs: string[]): Promise<boolean> {
  const backend = await getBackend()
  return backend.verifyProof({ proof: hexToBytes(proof), publicInputs })
}
