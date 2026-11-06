import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { bestEffort } from "@obsidion/core/errors"
import { barretenbergWasm } from "./barretenberg"

/** Starts bb.js on these options; a failure resurfaces where the PXE first hashes. */
export async function warmBarretenberg(): Promise<void> {
  const start = async () => BarretenbergSync.initSingleton(barretenbergWasm())
  await bestEffort("unknown", start())
}
