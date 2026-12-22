import {
  L1IdentityUnavailableError,
  PortalIdentityMismatchError,
  networkHasSwapStack,
  nodeIdentityMismatch,
  profileRollupSkew,
  verifyNodeIdentity,
  within,
  type NodeIdentityInfo,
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

function identityFromNode(info: NodeIdentityInfo): ChainIdentity {
  return {
    l1ChainId: info.l1ChainId,
    rollupVersion: String(info.rollupVersion),
    rollupAddress: info.l1ContractAddresses.rollupAddress.toString().toLowerCase(),
    inboxAddress: info.l1ContractAddresses.inboxAddress.toString().toLowerCase(),
  }
}

const NODE_READ_TIMEOUT_MS = 30_000

export function identityReads(config: WebWalletConfig, l1: PublicClient, node: AztecNode) {
  return Promise.allSettled([
    readPortalChainIdentity(l1, config.oxideProfile.portal as Hex, config.l1ChainId),
    within(node.getNodeInfo(), "getNodeInfo", { ms: NODE_READ_TIMEOUT_MS }),
  ])
}

export async function verifiedIdentity(
  analytics: Analytics,
  config: WebWalletConfig,
  reads: ReturnType<typeof identityReads>,
): Promise<ChainIdentity> {
  const [l1, info] = await reads
  if (l1.status === "rejected" && l1.reason instanceof PortalIdentityMismatchError) throw l1.reason
  if (info.status === "rejected") throw nodeUnreachable(info.reason)
  if (l1.status === "fulfilled") {
    verifyNodeIdentity({ nodeInfo: info.value, expected: l1.value })
    return assertProfileAgrees(analytics, config, l1.value)
  }
  const failure: unknown = l1.reason
  if (!(failure instanceof L1IdentityUnavailableError) || !config.endpoints.node.isDefault) {
    throw failure
  }
  if (info.value.l1ChainId !== config.l1ChainId) {
    throw nodeIdentityMismatch("l1ChainId", config.l1ChainId, info.value.l1ChainId)
  }
  console.error("L1 identity read failed; the default node boots on its own answers", failure.cause)
  analytics.fireEvent("node_identity_unverified", { call: failure.call })
  return assertProfileAgrees(analytics, config, identityFromNode(info.value))
}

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

export async function assertCustomL1RpcSimulates(config: WebWalletConfig): Promise<void> {
  if (config.endpoints.l1Rpc.isDefault || !networkHasSwapStack(config.network)) return
  await assertL1RpcSimulates(config.l1RpcUrl)
}
