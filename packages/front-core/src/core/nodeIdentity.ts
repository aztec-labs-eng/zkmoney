/**
 * The boot cross-check between the node and L1: the node's `getNodeInfo()` must agree with the
 * identity read through the portal on chain id, rollup version, rollup address and Inbox address.
 * A front makes both reads, the node's through `readNodeIdentity`, and words the refusal;
 * `bootIdentity` decides which identity stands.
 */

import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { NodeInfo } from "@aztec-labs/stdlib/contract"
import type { ChainIdentity } from "@obsidion/core/types"
import { L1IdentityUnavailableError, PortalIdentityMismatchError } from "@obsidion/sdk"
import { within } from "../engine/runtime"

export { L1IdentityUnavailableError, PortalIdentityMismatchError }

export type NodeIdentityField = keyof ChainIdentity

/** The node disagrees with L1 on `field`; `expected` is L1's value, `got` the node's. */
export class NodeIdentityMismatchError extends Error {
  readonly field: NodeIdentityField
  readonly expected: string | number
  readonly got: string | number

  constructor({
    field,
    expected,
    got,
  }: {
    field: NodeIdentityField
    expected: string | number
    got: string | number
  }) {
    super(`node reports ${field} ${got}, L1 says ${expected}`)
    this.name = "NodeIdentityMismatchError"
    this.field = field
    this.expected = expected
    this.got = got
    Object.setPrototypeOf(this, NodeIdentityMismatchError.prototype)
  }
}

export type NodeIdentityInfo = Pick<NodeInfo, "l1ChainId" | "rollupVersion"> & {
  l1ContractAddresses: Pick<NodeInfo["l1ContractAddresses"], "rollupAddress" | "inboxAddress">
}

/** The node client has no request timeout, and a node that never answers would hold the boot. */
const NODE_READ_TIMEOUT_MS = 30_000

/** The node's side of the identity. Rejects once the node has gone that long without an answer. */
export function readNodeIdentity(node: Pick<AztecNode, "getNodeInfo">): Promise<NodeIdentityInfo> {
  return within(node.getNodeInfo(), "getNodeInfo", { ms: NODE_READ_TIMEOUT_MS })
}

/** Throws `NodeIdentityMismatchError` for the first field the node and L1 disagree on. */
export function verifyNodeIdentity({
  nodeInfo,
  expected,
}: {
  nodeInfo: NodeIdentityInfo
  expected: ChainIdentity
}): void {
  if (nodeInfo.l1ChainId !== expected.l1ChainId) {
    throw new NodeIdentityMismatchError({
      field: "l1ChainId",
      expected: expected.l1ChainId,
      got: nodeInfo.l1ChainId,
    })
  }
  const rollupVersion = String(nodeInfo.rollupVersion)
  if (rollupVersion !== expected.rollupVersion) {
    throw new NodeIdentityMismatchError({
      field: "rollupVersion",
      expected: expected.rollupVersion,
      got: rollupVersion,
    })
  }
  const rollupAddress = nodeInfo.l1ContractAddresses.rollupAddress.toString().toLowerCase()
  if (rollupAddress !== expected.rollupAddress.toLowerCase()) {
    throw new NodeIdentityMismatchError({
      field: "rollupAddress",
      expected: expected.rollupAddress,
      got: rollupAddress,
    })
  }
  const inboxAddress = nodeInfo.l1ContractAddresses.inboxAddress.toString().toLowerCase()
  if (inboxAddress !== expected.inboxAddress.toLowerCase()) {
    throw new NodeIdentityMismatchError({
      field: "inboxAddress",
      expected: expected.inboxAddress,
      got: inboxAddress,
    })
  }
}

function identityFromNode(info: NodeIdentityInfo): ChainIdentity {
  return {
    l1ChainId: info.l1ChainId,
    rollupVersion: String(info.rollupVersion),
    rollupAddress: info.l1ContractAddresses.rollupAddress.toString().toLowerCase(),
    inboxAddress: info.l1ContractAddresses.inboxAddress.toString().toLowerCase(),
  }
}

/** What a boot holds the chain to. */
export interface IdentityExpectations {
  l1ChainId: number
  /** The node is the build's own, not one the user set in its place. */
  nodeIsDefault: boolean
}

export interface BootIdentity {
  identity: ChainIdentity
  /** Why L1 gave no identity, when the node's own answers stand in for it. */
  unverified?: L1IdentityUnavailableError
}

/**
 * The identity a wallet boots on, judged from the settled L1 and node reads. L1 is the source and
 * the node must agree with it. Only the default node may boot on its own answers, and only when L1
 * yields no identity at all and the node names this network's chain: a wrong-chain RPC or a
 * disagreeing node refuses whichever node it is, and a custom node refuses on anything but
 * agreement. A failed node read rethrows its reason.
 */
export function bootIdentity(
  l1: PromiseSettledResult<ChainIdentity>,
  node: PromiseSettledResult<NodeIdentityInfo>,
  expect: IdentityExpectations,
): BootIdentity {
  // A wrong-chain RPC is the more specific finding, whatever the node did.
  if (l1.status === "rejected" && l1.reason instanceof PortalIdentityMismatchError) throw l1.reason
  if (node.status === "rejected") throw node.reason
  if (l1.status === "fulfilled") {
    verifyNodeIdentity({ nodeInfo: node.value, expected: l1.value })
    return { identity: l1.value }
  }
  const failure: unknown = l1.reason
  if (!(failure instanceof L1IdentityUnavailableError) || !expect.nodeIsDefault) throw failure
  // The chain id needs no L1 read, so a default node on another chain is refused even now.
  if (node.value.l1ChainId !== expect.l1ChainId) {
    throw new NodeIdentityMismatchError({
      field: "l1ChainId",
      expected: expect.l1ChainId,
      got: node.value.l1ChainId,
    })
  }
  return { identity: identityFromNode(node.value), unverified: failure }
}

/**
 * The profile's `shared.rollupVersion` against the pinned identity's. A difference is config drift,
 * not a node fault; the platform decides what it costs.
 */
export function profileRollupSkew(
  profileRollupVersion: string,
  identity: Pick<ChainIdentity, "rollupVersion">,
): { profile: string; l1: string } | undefined {
  if (profileRollupVersion === identity.rollupVersion) return undefined
  return { profile: profileRollupVersion, l1: identity.rollupVersion }
}
