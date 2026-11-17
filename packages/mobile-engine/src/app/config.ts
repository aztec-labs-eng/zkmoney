import { Network, REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import type { RegistrationAsks } from "./signup"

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

type AskEnv = Partial<
  Record<
    "VITE_REGISTRATION_ASK_DEPOSIT_TOTAL" | "VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL",
    string
  >
>

/**
 * What a registration of each kind is asked to deposit, in 18-dp base units, from the variables the
 * web wallet's deploys set. A figure the build leaves out, or that is not a whole number, is core's,
 * as in the web wallet, so both fronts quote the same deposit.
 */
export function readAsks(env: AskEnv): RegistrationAsks {
  const figure = (raw: string | undefined, fallback: bigint) =>
    raw && /^\d+$/.test(raw) ? BigInt(raw) : fallback
  return {
    standard: figure(
      env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL,
      REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
    ),
    earned_tag: figure(
      env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL,
      REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
    ),
  }
}
