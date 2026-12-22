import type { NodeInfo } from "@aztec-labs/stdlib/contract"
import type { ChainIdentity } from "@obsidion/core/types"
import { WalletError } from "../engine/errors"

export { L1IdentityUnavailableError, PortalIdentityMismatchError } from "@obsidion/sdk"

export type NodeIdentityField = keyof ChainIdentity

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

export function profileRollupSkew(
  profileRollupVersion: string,
  identity: Pick<ChainIdentity, "rollupVersion">,
): { profile: string; l1: string } | undefined {
  if (profileRollupVersion === identity.rollupVersion) return undefined
  return { profile: profileRollupVersion, l1: identity.rollupVersion }
}
