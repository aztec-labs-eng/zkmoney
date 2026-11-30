/**
 * The chain identity the wallet boots on: L1 names it, and the node must agree. The boot and the pay
 * page both read it.
 */
import {
  L1IdentityUnavailableError,
  PortalIdentityMismatchError,
  WalletError,
  networkHasSwapStack,
  profileRollupSkew,
  verifyNodeIdentity,
  within,
  type NodeIdentityInfo,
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
  if (info.status === "rejected") throw new NodeUnreachableError(info.reason)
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
    const [expected, got] = [String(config.l1ChainId), String(info.value.l1ChainId)]
    throw new WalletError(
      "node.identityMismatch",
      `node reports l1ChainId ${got}, L1 says ${expected}`,
      {
        data: { field: "l1ChainId", expected, got },
      },
    )
  }
  console.error("L1 identity read failed; the default node boots on its own answers", failure.cause)
  analytics.fireEvent("node_identity_unverified", { call: failure.call })
  return assertProfileAgrees(analytics, config, identityFromNode(info.value))
}

/** The profile's RPC is checked when the profile is published; a custom RPC must pass at boot. */
export async function assertCustomL1RpcSimulates(config: WebWalletConfig): Promise<void> {
  if (config.endpoints.l1Rpc.isDefault || !networkHasSwapStack(config.network)) return
  await assertL1RpcSimulates(config.l1RpcUrl)
}
