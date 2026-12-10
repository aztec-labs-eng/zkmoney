/**
 * The chain identity the wallet boots on: L1 names it, and the node must agree. The boot and the pay
 * page both read it.
 */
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

function identityFromNode(info: NodeIdentityInfo): ChainIdentity {
  return {
    l1ChainId: info.l1ChainId,
    rollupVersion: String(info.rollupVersion),
    rollupAddress: info.l1ContractAddresses.rollupAddress.toString().toLowerCase(),
    inboxAddress: info.l1ContractAddresses.inboxAddress.toString().toLowerCase(),
  }
}

// The node client has no request timeout, so a node that accepts the connection and never answers
// would hold the boot forever; the L1 reads carry their own.
const NODE_READ_TIMEOUT_MS = 30_000

/**
 * The L1 and node reads `verifiedIdentity` judges. They fire no events, so a boot can start them
 * before consent is bound.
 */
export function identityReads(config: WebWalletConfig, l1: PublicClient, node: AztecNode) {
  return Promise.allSettled([
    readPortalChainIdentity(l1, config.oxideProfile.portal as Hex, config.l1ChainId),
    within(node.getNodeInfo(), "getNodeInfo", { ms: NODE_READ_TIMEOUT_MS }),
  ])
}

/**
 * The identity the wallet boots on. L1 is the source and the node must agree with it. Only the
 * default node may boot on its own answers, and only when L1 yields no identity at all and the
 * node names this network's chain: a wrong-chain RPC or a disagreeing node refuses whichever node
 * it is, and a custom node refuses on anything but agreement.
 */
export async function verifiedIdentity(
  analytics: Analytics,
  config: WebWalletConfig,
  reads: ReturnType<typeof identityReads>,
): Promise<ChainIdentity> {
  const [l1, info] = await reads
  // A wrong-chain RPC is the more specific finding, whatever the node did.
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
  // The chain id needs no L1 read, so a default node on another chain is refused even now.
  if (info.value.l1ChainId !== config.l1ChainId) {
    throw nodeIdentityMismatch("l1ChainId", config.l1ChainId, info.value.l1ChainId)
  }
  console.error("L1 identity read failed; the default node boots on its own answers", failure.cause)
  analytics.fireEvent("node_identity_unverified", { call: failure.call })
  return assertProfileAgrees(analytics, config, identityFromNode(info.value))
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
