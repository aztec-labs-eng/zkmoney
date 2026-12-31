import { Network } from "@obsidion/core/constants"
import type { PredicateScreeningConfig } from "@obsidion/front-core/headless"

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
  /** Screens a withdrawal's recipient, under the web wallet's `VITE_PREDICATE_*` names. */
  predicate?: PredicateScreeningConfig
  /**
   * The wallet proxy the page posts its usage data and error reports to, of the tier the build
   * reports to (`vite.config.ts`). Without it the page sends none.
   */
  usageUrl?: string
  /**
   * The wallet proxy's price and market routes Invest reads, as absolute URLs, since the page reads
   * from its own origin. Without them Invest shows no price.
   */
  pricesUrl?: string
  marketUrl?: string
}

type Env = Partial<
  Record<
    | "VITE_NETWORK"
    | "VITE_CONFIG_PROFILE_URL"
    | "VITE_CONFIG_EXPECTED_PROFILE_ID"
    | "VITE_L1_RPC_URL"
    | "VITE_NODE_API_KEY"
    | "VITE_LINK_ORIGIN"
    | "VITE_PREDICATE_VERIFICATION_HASH"
    | "VITE_PREDICATE_CHAIN"
    | "VITE_PREDICATE_API_KEY"
    | "VITE_PREDICATE_BASE_URL"
    | "VITE_ZKMONEY_API_URL"
    | "VITE_PRICES_URL"
    | "VITE_MARKET_URL"
    | "VITE_PASSKEY_ENVIRONMENT",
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
    ...(env.VITE_PREDICATE_VERIFICATION_HASH && {
      predicate: {
        verificationHash: env.VITE_PREDICATE_VERIFICATION_HASH,
        chain: env.VITE_PREDICATE_CHAIN ?? "",
        apiKey: env.VITE_PREDICATE_API_KEY || undefined,
        baseUrl: env.VITE_PREDICATE_BASE_URL || undefined,
      },
    }),
    usageUrl: env.VITE_ZKMONEY_API_URL?.replace(/\/$/, "") || undefined,
    pricesUrl: env.VITE_PRICES_URL?.replace(/\/$/, "") || undefined,
    marketUrl: env.VITE_MARKET_URL?.replace(/\/$/, "") || undefined,
  }
}

/**
 * Whether the page offers the multi-passkey flow: a second key beside the passkey. A page built for
 * production's passkeys offers none, as the app's production variant shows none
 * (packages/mobile/app.config.ts).
 */
export const multiPasskeyOf = (env: Env): boolean => env.VITE_PASSKEY_ENVIRONMENT !== "production"

/**
 * Whether the page splits bills and reads split links. A page built for production's passkeys leaves
 * them to the browser, as the app's production variant does (packages/mobile/app.config.ts).
 */
export const splitBillOf = (env: Env): boolean => env.VITE_PASSKEY_ENVIRONMENT !== "production"
