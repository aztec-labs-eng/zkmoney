import type { Environment } from "./environment"

/** Signed env-registry manifest: `history` holds one entry per environment tuple. */
export interface Manifest {
  version: string
  pinnedHashes: Record<string, string>
  history: Environment[]
}
