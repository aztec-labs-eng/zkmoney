/**
 * Loads the compiled zkJWT standalone circuit manifest.
 * Bundled via Metro — the JSON is included in the app binary.
 *
 * Parallel to appAttestCircuit.ts. Re-run after circuit changes:
 *   (cd packages/contracts/circuits/zkJWT && aztec-nargo compile)
 *   cp packages/contracts/circuits/zkJWT/target/zkJWT.json \
 *      packages/contracts/src/artifacts/target/zkJWT/zkJWT.json
 */

import { canonicalGenerationStack } from "@obsidion/front-core"
import type { PackagedCircuit } from "../../../modules/noir-prover"

// Version-bearing like the App Attest circuit: the bytecode + derived VK must
// match the seamed bb (BBRNV4 on a v4-canonical device), so bundle both
// generations' compiled manifests (inert JSON) and select the canonical one.
import circuitManifestV5 from "../../../../../contracts/src/artifacts/target/zkJWT/zkJWT.json"
import circuitManifestV4 from "../../../../generations/v4/contracts/src/artifacts/target/zkJWT/zkJWT.json"

export function getZkJwtCircuitManifest(): PackagedCircuit {
  const manifest = canonicalGenerationStack() === "v4" ? circuitManifestV4 : circuitManifestV5
  return manifest as PackagedCircuit
}
