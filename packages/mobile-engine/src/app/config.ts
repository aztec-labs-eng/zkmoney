import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"

/**
 * The web wallet's Predicate settings, less its key: the page ships inside the app, so it screens
 * through the proxy that adds the key, at `VITE_PREDICATE_BASE_URL`.
 */
const PREDICATE_SETTINGS = [
  "VITE_PREDICATE_VERIFICATION_HASH",
  "VITE_PREDICATE_CHAIN",
  "VITE_PREDICATE_BASE_URL",
  "VITE_PREDICATE_DISABLED",
] as const

export type PredicateSettings = Partial<Record<(typeof PREDICATE_SETTINGS)[number], string>>

/** The build's settings, under the web wallet's variable names. */
export interface EngineConfig {
  network: string
  profileUrl?: string
  expectedProfileId?: string
  /** Read in place of the profile's L1 RPC. */
  l1RpcUrl?: string
  /** Sent to a node behind a gateway. It ships in the bundle, as the web wallet's does. */
  nodeApiKey?: string
  /** The web wallet a paylink or a request link opens in, in place of the network's own. */
  linkOrigin?: string
  /** Absent when the build sets none. */
  predicate?: PredicateSettings
}

type Env = Partial<
  Record<
    | "VITE_NETWORK"
    | "VITE_CONFIG_PROFILE_URL"
    | "VITE_CONFIG_EXPECTED_PROFILE_ID"
    | "VITE_L1_RPC_URL"
    | "VITE_NODE_API_KEY"
    | "VITE_LINK_ORIGIN",
    string
  >
> &
  PredicateSettings

/** Checks nothing, so a bad setting fails the wallet's boot, which the app can show. */
export function readEngineConfig(env: Env): EngineConfig {
  const predicate: PredicateSettings = Object.fromEntries(
    PREDICATE_SETTINGS.flatMap((name) => (env[name] ? [[name, env[name]]] : [])),
  )
  return {
    network: env.VITE_NETWORK || Network.SANDBOX,
    profileUrl: env.VITE_CONFIG_PROFILE_URL || undefined,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID || undefined,
    l1RpcUrl: env.VITE_L1_RPC_URL || undefined,
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    linkOrigin: env.VITE_LINK_ORIGIN || undefined,
    ...(Object.keys(predicate).length > 0 && { predicate }),
  }
}

/**
 * Refuses a build whose settings hold the Predicate key: Vite writes every setting into the page,
 * which ships inside the app.
 */
export function refuseScreeningKey(env: Record<string, string | undefined>): void {
  if (env.VITE_PREDICATE_API_KEY !== undefined)
    throw new WalletError(
      "config.invalid",
      "VITE_PREDICATE_API_KEY is set: the page screens through the proxy, which adds the key",
    )
}
