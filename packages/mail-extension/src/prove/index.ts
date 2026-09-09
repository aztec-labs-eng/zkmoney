/**
 * Which prover the extension uses, in one place.
 *
 * `where` is the swap. A local prover in the browser lands as another case here and a module beside
 * `remote.ts`; no caller changes, because no caller knows where proving happens.
 */

import { createRemoteProver } from "./remote"
import type { ProverTransport } from "./prover"

export type { ProofResponse, ProveInput, ProverTransport } from "./prover"
export { ProveFailure } from "./prover"
export { createRemoteProver } from "./remote"

export interface ProverConfig {
  where: "remote"
  /** Origin of `@obsidion/invoice-prover`. */
  baseUrl: string
  authToken?: string
}

const CONFIG_KEY = "prover.config"

export async function readProverConfig(): Promise<ProverConfig | null> {
  const stored = await chrome.storage.local.get(CONFIG_KEY)
  const config = stored[CONFIG_KEY] as ProverConfig | undefined
  return config?.baseUrl ? config : null
}

export async function writeProverConfig(config: ProverConfig): Promise<void> {
  await chrome.storage.local.set({ [CONFIG_KEY]: config })
}

/** Throws rather than falling back: a caller with no prover must say so, not prove nothing. */
export async function prover(): Promise<ProverTransport> {
  const config = await readProverConfig()
  if (config === null) throw new Error("no prover is configured — see README, Proving")
  return createRemoteProver({
    baseUrl: config.baseUrl,
    ...(config.authToken ? { authToken: config.authToken } : {}),
  })
}
