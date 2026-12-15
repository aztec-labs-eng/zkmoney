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
import { WalletError } from "@obsidion/core/errors"
import { assertL1RpcSimulates } from "@obsidion/core/oxide"
import type { ChainIdentity } from "@obsidion/core/types"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Hex, PublicClient } from "viem"
import type { WebWalletConfig } from "../config/env"
import type { Analytics } from "../lib/analytics"
import { nodeUnreachable } from "../platform/wallet"

/**
 * Refuses a pinned identity the profile disagrees with, and reports the skew. The wallet database is
 * named after the profile's version and the PXE store after the pinned identity, so booting would
 * split wallet state.
 */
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
  throw new WalletError(
    "config.rollupSkew",
    `config profile says rollupVersion ${skew.profile}, the wallet is pinned to ${skew.l1}`,
    { data: { profile: skew.profile, pinned: skew.l1 } },
  )
}

/**
 * The L1 and node reads `verifiedIdentity` judges, the node's failing as `node.unreachable`.
 * They fire no events, so a boot can start them before consent is bound.
 */
export function identityReads(config: WebWalletConfig, l1: PublicClient, node: AztecNode) {
  return Promise.allSettled([
    readPortalChainIdentity(l1, config.oxideProfile.portal as Hex, config.l1ChainId),
    readNodeIdentity(node).catch((cause: unknown) => {
      throw nodeUnreachable(cause)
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

/**
 * The rollup the active tab verified before the app mounted. Without one (demo mode) it reads the
 * identity the boot would: L1's, with the default node standing in when L1 gives no answer.
 */
export async function rollupAddressOf(
  analytics: Analytics,
  { config, chain }: { config: WebWalletConfig; chain: { l1Client(): PublicClient } },
  node: AztecNode,
  identity?: ChainIdentity,
): Promise<string> {
  if (identity) return identity.rollupAddress
  const reads = identityReads(config, chain.l1Client(), node)
  return (await verifiedIdentity(analytics, config, reads)).rollupAddress
}

/** The profile's RPC is checked when the profile is published; a custom RPC must pass at boot. */
export async function assertCustomL1RpcSimulates(config: WebWalletConfig): Promise<void> {
  if (config.endpoints.l1Rpc.isDefault || !networkHasSwapStack(config.network)) return
  await assertL1RpcSimulates(config.l1RpcUrl)
}
