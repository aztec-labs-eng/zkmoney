import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { walletBaseUrl } from "@obsidion/front-core"

/** The build's settings, under the web wallet's variable names. */
export interface EngineConfig {
  network: string
  profileUrl?: string
  expectedProfileId?: string
  /** Read in place of the profile's L1 RPC. */
  l1RpcUrl?: string
  /** Sent to a node behind a gateway. It ships in the bundle, as the web wallet's does. */
  nodeApiKey?: string
  /**
   * The web wallet a paylink or a request link opens in, in place of the network's own. Only the
   * sandbox may name one (`mintOrigin`).
   */
  linkOrigin?: string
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
  }
}

/**
 * The host the page mints paylinks and request links on: the network's web wallet. Its association
 * file lists the app under `applinks` for `/link` and `/pay/<name>`, so a tapped link opens the
 * app. A link on any other host opens in the browser, so off the sandbox a build that names
 * another fails its boot.
 */
export function mintOrigin(config: EngineConfig, network: Network): string {
  const own = walletBaseUrl(network)
  const named = config.linkOrigin?.replace(/\/$/, "")
  if (!named || named === own) return own
  if (network !== Network.SANDBOX)
    throw new WalletError("config.invalid", `${network} links are minted on ${own}`)
  return named
}
