// A vault move's way back when its route cannot run: `MultiStepExecutor.recover` releases the
// withdrawal itself and pays all of it but the prover tip to the recipient the recovery account
// signs for.
import {
  encodeMultiStepRecover,
  multiStepRecoveryDigest,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import type { Address, Hex } from "viem"

export type { WithdrawArgs }

export async function buildMultiStepRecoverCall(args: {
  executor: Address
  /** The portal the burn withdraws from. */
  portal: Address
  chainId: bigint
  /** The burn's release arguments, as the portal's `withdraw` takes them. */
  release: WithdrawArgs
  recoverySalt: Hex
  account: Address
  /** Signs a digest as `account`. */
  sign: (digest: Hex) => Promise<Hex>
  recipient: Address
  /** Unix seconds. */
  deadline: bigint
}): Promise<{ to: Address; data: Hex }> {
  const { executor, release, recipient, deadline } = args
  const digest = multiStepRecoveryDigest({
    executor,
    chainId: args.chainId,
    withdrawalId: release.withdrawalId,
    recipient,
    deadline,
  })
  const data = encodeMultiStepRecover({
    portal: args.portal,
    args: release,
    recoverySalt: args.recoverySalt,
    account: args.account,
    signature: await args.sign(digest),
    recipient,
    deadline,
  })
  return { to: executor, data }
}
