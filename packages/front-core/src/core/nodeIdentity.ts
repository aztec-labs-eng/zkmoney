/**
 * The boot cross-check between the node and L1: the node's `getNodeInfo()` must agree with the
 * identity read through the portal on chain id, rollup version, rollup address and Inbox address.
 * Pure; the platform boot performs both reads and decides what a mismatch means.
 */

import type { NodeInfo } from "@aztec-labs/stdlib/contract"
import type { ChainIdentity } from "@obsidion/core/types"
import { WalletError } from "../engine/errors"

export { L1IdentityUnavailableError, PortalIdentityMismatchError } from "@obsidion/sdk"

export type NodeIdentityField = keyof ChainIdentity

/** The `node.identityMismatch` error for `field`, with `field`, `expected` and `got` in `data`. */
export const nodeIdentityMismatch = (
  field: NodeIdentityField,
  expected: string | number,
  got: string | number,
) =>
  new WalletError("node.identityMismatch", `node reports ${field} ${got}, L1 says ${expected}`, {
    data: { field, expected: String(expected), got: String(got) },
  })

export type NodeIdentityInfo = Pick<NodeInfo, "l1ChainId" | "rollupVersion"> & {
  l1ContractAddresses: Pick<NodeInfo["l1ContractAddresses"], "rollupAddress" | "inboxAddress">
}

/** Throws `node.identityMismatch` for the first field the node and L1 disagree on. */
export function verifyNodeIdentity({
  nodeInfo,
  expected,
}: {
  nodeInfo: NodeIdentityInfo
  expected: ChainIdentity
}): void {
  if (nodeInfo.l1ChainId !== expected.l1ChainId) {
    throw nodeIdentityMismatch("l1ChainId", expected.l1ChainId, nodeInfo.l1ChainId)
  }
  const rollupVersion = String(nodeInfo.rollupVersion)
  if (rollupVersion !== expected.rollupVersion) {
    throw nodeIdentityMismatch("rollupVersion", expected.rollupVersion, rollupVersion)
  }
  const rollupAddress = nodeInfo.l1ContractAddresses.rollupAddress.toString().toLowerCase()
  if (rollupAddress !== expected.rollupAddress.toLowerCase()) {
    throw nodeIdentityMismatch("rollupAddress", expected.rollupAddress, rollupAddress)
  }
  const inboxAddress = nodeInfo.l1ContractAddresses.inboxAddress.toString().toLowerCase()
  if (inboxAddress !== expected.inboxAddress.toLowerCase()) {
    throw nodeIdentityMismatch("inboxAddress", expected.inboxAddress, inboxAddress)
  }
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
