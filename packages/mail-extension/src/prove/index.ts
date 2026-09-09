/**
 * Which prover the extension uses, in one place.
 *
 * `where` is the swap, and it is the privacy decision: `remote` sends the message to
 * `@obsidion/invoice-prover`, `local` proves it in an offscreen document and sends nothing. No
 * caller changes between them, because no caller knows where proving happens.
 */

import { createLocalProver } from "./local"
import { createRemoteProver } from "./remote"
import type { ProverTransport } from "./prover"

export type { ProofResponse, ProveInput, ProverTransport } from "./prover"
export { ProveFailure } from "./prover"
export { createLocalProver } from "./local"
export { createRemoteProver } from "./remote"
export { probeProving } from "./offscreen/client"

export interface ProverConfig {
  where: "remote" | "local"
  /** Origin of `@obsidion/invoice-prover`. Unused when proving locally. */
  baseUrl?: string
  authToken?: string
}

/** What only the caller can supply: which bytes the signature covers. See `local.ts`. */
export interface ProverDeps {
  signedBody: (message: Uint8Array) => Uint8Array
}

const CONFIG_KEY = "prover.config"

export async function readProverConfig(): Promise<ProverConfig | null> {
  const stored = await chrome.storage.local.get(CONFIG_KEY)
  const config = stored[CONFIG_KEY] as ProverConfig | undefined
  if (!config) return null
  return config.where === "local" || config.baseUrl ? config : null
}

export async function writeProverConfig(config: ProverConfig): Promise<void> {
  await chrome.storage.local.set({ [CONFIG_KEY]: config })
}

/** Throws rather than falling back: a caller with no prover must say so, not prove nothing. */
export async function prover(deps: ProverDeps): Promise<ProverTransport> {
  const config = await readProverConfig()
  if (config === null) throw new Error("no prover is configured — see README, Proving")
  if (config.where === "local") return createLocalProver({ signedBody: deps.signedBody })
  if (!config.baseUrl) throw new Error("the remote prover has no baseUrl — see README, Proving")
  return createRemoteProver({
    baseUrl: config.baseUrl,
    ...(config.authToken ? { authToken: config.authToken } : {}),
  })
}
