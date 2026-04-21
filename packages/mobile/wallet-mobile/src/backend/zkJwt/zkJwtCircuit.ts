/**
 * Loads the compiled zkJWT standalone circuit manifest.
 * Bundled via Metro — the JSON is included in the app binary.
 *
 * Parallel to appAttestCircuit.ts. Re-run after circuit changes:
 *   (cd packages/contracts/circuits/zkJWT && aztec-nargo compile)
 *   cp packages/contracts/circuits/zkJWT/target/zkJWT.json \
 *      packages/contracts/src/artifacts/target/zkJWT/zkJWT.json
 */

import type { PackagedCircuit } from "../../../modules/noir-prover"

// Metro bundles this JSON at build time.
import circuitManifest from "../../../../../contracts/src/artifacts/target/zkJWT/zkJWT.json"

export function getZkJwtCircuitManifest(): PackagedCircuit {
  return circuitManifest as PackagedCircuit
}
