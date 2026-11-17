import { createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { MULTICALL3_ADDRESS } from "@obsidion/sdk"
import {
  fetchSignupResolverRecord,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
} from "@obsidion/front-core"
import { l1Transport, type WebWalletConfig } from "./env"


/** The fleet a deployment's requests go to: the configured enclave override, else the manifest's router URL. */
export function fleetUrl(
  config: WebWalletConfig,
  tuple: Pick<OxideEnvTuple, "enclaveUrl">,
): string {
  return config.enclaveUrl ? `${config.enclaveUrl}/rpc` : tuple.enclaveUrl
}

/**
 * Read a manifest field a rail cannot run without — a thin manifest fails
 * here, naming the field, instead of as a TypeError deep in the flow.
 */
export function requireTupleField<K extends keyof OxideEnvTuple>(
  tuple: OxideEnvTuple,
  field: K,
): NonNullable<OxideEnvTuple[K]> {
  const value = tuple[field]
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    throw new Error(`oxide manifest lacks ${String(field)}`)
  }
  return value
}

/** One L1 public client over the configured chain + RPC. */
export function l1PublicClient(config: WebWalletConfig): PublicClient {
  return createPublicClient({
    chain: config.l1Chain,
    transport: l1Transport(config),
  }) as PublicClient
}

/** An L1 client that folds the contract reads it is handed within 50 ms into one Multicall3 call. */
export function l1MulticallClient(config: WebWalletConfig): PublicClient {
  const chain = {
    ...config.l1Chain,
    contracts: { ...config.l1Chain.contracts, multicall3: { address: MULTICALL3_ADDRESS } },
  }
  return createPublicClient({
    chain,
    transport: l1Transport(config),
    // viem's default 1 KiB of calldata per batch holds six predictSIPA reads.
    batch: { multicall: { wait: 50, batchSize: 16_384 } },
  }) as PublicClient
}

/**
 * The L2 address a registration asks oxide's NamePortal to report the claimed name to: this
 * deployment's ClaimFPC, whose registration rail consumes that message. It is committed into the
 * registration intent, so it is also part of the derived SIPA address — every path that re-derives
 * one (claim, sweep, seed, resume) reads it from here so they all reproduce the same address.
 *
 * A registration that named nobody would succeed and emit no message, leaving the rail permanently
 * closed to the account with nothing to show why, so an absent address fails the claim instead.
 */
function namePortalRecipient(config: WebWalletConfig): Hex {
  if (!config.claimFpcAddress) {
    throw new Error(
      "the config profile carries no claimFpc address — a registration would name no recipient " +
        "for the name message, and the sponsored rail would never admit this account",
    )
  }
  return config.claimFpcAddress as Hex
}

export type ResolverRecord = Awaited<ReturnType<typeof fetchSignupResolverRecord>>

/** The oxide env plus the L1 client it was read through: the preamble every onboarding rail (claim, detection,
 * recovery) builds. */
export function oxideEnvOf(
  config: WebWalletConfig,
  tuple: OxideEnvTuple,
  publicClient: PublicClient,
  resolver: ResolverRecord,
) {
  const env = oxideEnvFromTuple(tuple, {
    resolverOperator: resolver.owner as Address,
    l1ChainId: config.l1ChainId,
    accountFactory: resolveOxideAccountFactory({ tuple }),
    namePortalRecipient: namePortalRecipient(config),
  })
  return { tuple, env, publicClient, resolver }
}

export type OxideEnv = ReturnType<typeof oxideEnvOf>
