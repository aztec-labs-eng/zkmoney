import { Network } from "@obsidion/core/constants"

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
  /**
   * The wallet proxy the page posts its usage data and error reports to, of the tier the build
   * reports to (`vite.config.ts`). Without it the page sends none.
   */
  usageUrl?: string
}

type Env = Partial<
  Record<
    | "VITE_NETWORK"
    | "VITE_CONFIG_PROFILE_URL"
    | "VITE_CONFIG_EXPECTED_PROFILE_ID"
    | "VITE_L1_RPC_URL"
    | "VITE_NODE_API_KEY"
    | "VITE_LINK_ORIGIN"
    | "VITE_ZKMONEY_API_URL",
    string
  >
>

/** Checks nothing, so a bad setting fails the wallet's boot, which the app can show. */
export function readEngineConfig(env: Env): EngineConfig {
  return {
    network: env.VITE_NETWORK || Network.SANDBOX,
    profileUrl: env.VITE_CONFIG_PROFILE_URL || undefined,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID || undefined,
    l1RpcUrl: env.VITE_L1_RPC_URL || undefined,
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    linkOrigin: env.VITE_LINK_ORIGIN || undefined,
    usageUrl: env.VITE_ZKMONEY_API_URL?.replace(/\/$/, "") || undefined,
  }
}
