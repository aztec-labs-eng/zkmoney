import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { bestEffort } from "@obsidion/core/errors"
import { barretenbergWasm } from "./bbWasmPath"

/** Starts bb.js on these options; a failure resurfaces where the PXE first hashes. */
export async function warmBarretenberg(): Promise<void> {
  await bestEffort("unknown", BarretenbergSync.initSingleton(barretenbergWasm()))
}
