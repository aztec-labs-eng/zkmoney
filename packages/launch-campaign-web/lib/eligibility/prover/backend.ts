// One lazily-constructed UltraHonk backend per execution context (worker, server, or test).
// Single-threaded so it never needs SharedArrayBuffer / cross-origin isolation; proving already
// runs inside a Web Worker, so the UI thread stays free.

import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import circuit from "../circuit/eligibility.json"

let backend: Promise<UltraHonkBackend> | null = null

export function getBackend(): Promise<UltraHonkBackend> {
  if (!backend) {
    // BB_WASM_PATH points bb.js at its wasm when the module layout can't (the bundled Lambda,
    // src/api/aws/context.ts sets it); browsers have no process and always use the default.
    const wasmPath = typeof process !== "undefined" ? process.env?.BB_WASM_PATH : undefined
    backend = Barretenberg.new({ threads: 1, wasmPath })
      .then((api) => new UltraHonkBackend(circuit.bytecode, api))
      .catch((error: unknown) => {
        // A cached rejection (transient wasm fetch/CRS failure) would fail every later proof in
        // this worker or warm Lambda; drop it so the next attempt initializes fresh.
        backend = null
        throw error
      })
  }
  return backend
}
