import { WalletError } from "@obsidion/core/errors"
import type { ChainIdentity } from "@obsidion/core/types"
import {
  bootIdentity,
  PortalIdentityMismatchError,
  profileRollupSkew,
  type BootIdentity,
  type NodeIdentityInfo,
} from "@obsidion/front-core/headless"

/**
 * The identity the page boots on. Its node is always the build's own, so the node may stand in for
 * an L1 that gives no identity. A node, RPC or profile that disagrees is a wrong setting.
 */
export function checkedIdentity(
  l1: PromiseSettledResult<ChainIdentity>,
  node: PromiseSettledResult<NodeIdentityInfo>,
  expect: { l1ChainId: number; profileRollupVersion: string },
): BootIdentity {
  try {
    const found = bootIdentity(l1, node, { l1ChainId: expect.l1ChainId, nodeIsDefault: true })
    // A profile on another rollup version is out of step with its own portal.
    const skew = profileRollupSkew(expect.profileRollupVersion, found.identity)
    if (skew) {
      const source = found.unverified ? "the node" : "L1"
      const detail = `the profile names rollup version ${skew.profile}, ${source} says ${skew.l1}`
      throw new WalletError("config.invalid", detail)
    }
    return found
  } catch (e) {
    const mismatch =
      e instanceof PortalIdentityMismatchError
        ? e
        : e instanceof WalletError && e.code === "node.identityMismatch"
        ? e.data
        : undefined
    if (mismatch) {
      // Not the error's own message, which names L1 even when the chain id is the network's.
      const detail = `${mismatch.field} is ${mismatch.got}, expected ${mismatch.expected}`
      throw new WalletError("config.invalid", detail, { cause: e })
    }
    throw e
  }
}
