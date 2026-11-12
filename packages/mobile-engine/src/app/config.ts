import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"

/** The build's settings, under the web wallet's variable names. */
export interface EngineConfig {
  network: string
  profileUrl?: string
  expectedProfileId?: string
  /** Sent to a node behind a gateway. It ships in the bundle, as the web wallet's does. */
  nodeApiKey?: string
}

type Env = Partial<
  Record<
    | "VITE_NETWORK"
    | "VITE_CONFIG_PROFILE_URL"
    | "VITE_CONFIG_EXPECTED_PROFILE_ID"
    | "VITE_NODE_API_KEY",
    string
  >
>

/** Checks nothing, so a bad setting fails the wallet's boot, which the app can show. */
export function readEngineConfig(env: Env): EngineConfig {
  return {
    network: env.VITE_NETWORK || Network.SANDBOX,
    profileUrl: env.VITE_CONFIG_PROFILE_URL || undefined,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID || undefined,
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
  }
}

export function parseNetwork(raw: string): Network {
  const network = Object.values(Network).find((known) => known === raw)
  if (!network) throw new WalletError("config.invalid", `unknown VITE_NETWORK "${raw}"`)
  return network
}
