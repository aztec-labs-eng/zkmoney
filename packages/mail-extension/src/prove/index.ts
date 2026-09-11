/**
 * Which prover the extension uses, in one place.
 *
 * `where` is the swap, and it is the privacy decision: `remote` sends the message to
 * `@obsidion/invoice-prover`, `local` proves it in an offscreen document and sends nothing. No
 * caller changes between them, because no caller knows where proving happens.
 */

import { createLocalProver } from "./local"
import { createRemoteProver } from "./remote"
import type { ProverConfig, ProverTransport } from "./prover"

export type { ProofResponse, ProveInput, ProverConfig, ProverTransport } from "./prover"
export { ProveFailure } from "./prover"
export { createLocalProver } from "./local"
export { createRemoteProver } from "./remote"
export { probeProving } from "./offscreen/client"

/** What only the caller can supply: which bytes the signature covers. See `local.ts`. */
export interface ProverDeps {
  signedBody: (message: Uint8Array) => Uint8Array
}

/**
 * `chrome.storage.local`, so the queue's keeper can read it and hand it to the proving document,
 * which has no storage of its own. Absent means local: the message never leaves the browser
 * unless somebody wrote otherwise here.
 */
export const CONFIG_KEY = "prover.config"

/** Where `@obsidion/invoice-prover` answers, written into the manifest at build time beside this default. */
export const DEFAULT_PROVER_ORIGIN = new URL(
  import.meta.env.VITE_INVOICE_PROVER_ORIGIN ?? "http://localhost:8066",
).origin

/** The prover's bearer token, when the build carries one. Absent where the prover runs in test mode. */
export const DEFAULT_PROVER_TOKEN: string | undefined =
  (import.meta.env.VITE_INVOICE_PROVER_TOKEN as string | undefined)?.trim() || undefined

/**
 * Moves proving to the service. The token comes from the config, the build, or one question; a
 * blank answer is a prover in test mode.
 */
export async function useServerProver(ask: (question: string) => string | null): Promise<void> {
  const config = (await readProverConfig()) ?? { where: "local" as const }
  const token =
    config.authToken ??
    DEFAULT_PROVER_TOKEN ??
    (ask("The prover's bearer token. Leave blank if it runs in test mode.") ?? "").trim()
  await writeProverConfig({
    ...config,
    where: "remote",
    // The build's origin, so a setting written against another port does not outlive a rebuild.
    baseUrl: DEFAULT_PROVER_ORIGIN,
    ...(token ? { authToken: token } : {}),
  })
}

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
