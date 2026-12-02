/**
 * The chain identity the wallet boots on: L1 names it, and the node must agree. The boot and the pay
 * page both read it.
 */
import {
  bootIdentity,
  networkHasSwapStack,
  profileRollupSkew,
  readNodeIdentity,
} from "@obsidion/front-core"
import { readPortalChainIdentity } from "@obsidion/sdk"
import { assertL1RpcSimulates } from "@obsidion/core/oxide"
import type { ChainIdentity } from "@obsidion/core/types"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Hex, PublicClient } from "viem"
import type { WebWalletConfig } from "../config/env"
import type { Analytics } from "../lib/analytics"
import { NodeUnreachableError } from "../platform/wallet"

/**
 * The config profile's rollup version is not the pinned one. The wallet database is named after the
 * profile's version and the PXE store after the pinned identity, so booting would split wallet state.
 */
export class ProfileRollupSkewError extends Error {
  constructor(readonly profile: string, readonly pinned: string) {
    super(`config profile says rollupVersion ${profile}, the wallet is pinned to ${pinned}`)
    this.name = "ProfileRollupSkewError"
  }
}

/** Refuses a pinned identity the profile disagrees with, and reports the skew. */
function assertProfileAgrees(
  analytics: Analytics,
  config: WebWalletConfig,
  identity: ChainIdentity,
): ChainIdentity {
  const skew = profileRollupSkew(config.profileRollupVersion, identity)
  if (!skew) return identity
  analytics.fireEvent("profile_rollup_skew", {
    profile_version: Number(skew.profile),
    l1_version: Number(skew.l1),
  })
  throw new ProfileRollupSkewError(skew.profile, skew.l1)
}

/**
 * The L1 and node reads `verifiedIdentity` judges, the node's failing as `NodeUnreachableError`.
 * They fire no events, so a boot can start them before consent is bound.
 */
export function identityReads(config: WebWalletConfig, l1: PublicClient, node: AztecNode) {
  return Promise.allSettled([
    readPortalChainIdentity(l1, config.oxideProfile.portal as Hex, config.l1ChainId),
    readNodeIdentity(node).catch((cause: unknown) => {
      throw new NodeUnreachableError(cause)
    }),
  ])
}

/**
 * The identity the wallet boots on: `bootIdentity`'s, held to the profile's rollup version. A boot
 * on the node's own answers is reported.
 */
export async function verifiedIdentity(
  analytics: Analytics,
  config: WebWalletConfig,
  reads: ReturnType<typeof identityReads>,
): Promise<ChainIdentity> {
  const [l1, info] = await reads
  const { identity, unverified } = bootIdentity(l1, info, {
    l1ChainId: config.l1ChainId,
    nodeIsDefault: config.endpoints.node.isDefault,
  })
  if (unverified) {
    console.error(
      "L1 identity read failed; the default node boots on its own answers",
      unverified.cause,
    )
    analytics.fireEvent("node_identity_unverified", { call: unverified.call })
  }
  return assertProfileAgrees(analytics, config, identity)
}

/** The profile's RPC is checked when the profile is published; a custom RPC must pass at boot. */
export async function assertCustomL1RpcSimulates(config: WebWalletConfig): Promise<void> {
  if (config.endpoints.l1Rpc.isDefault || !networkHasSwapStack(config.network)) return
  await assertL1RpcSimulates(config.l1RpcUrl)
}
