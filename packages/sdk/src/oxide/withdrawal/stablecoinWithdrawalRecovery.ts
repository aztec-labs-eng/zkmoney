import {
  encodeStablecoinWithdrawalRecover,
  stablecoinWithdrawalRecoveryDigest,
} from "@obsidion/l1-contracts/stablecoin_withdrawal/recovery.js"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import type { Address, Hex } from "viem"

export async function buildStablecoinWithdrawalRecoverCall(args: {
  executor: Address
  chainId: bigint
  release: WithdrawArgs
  recoverySalt: Hex
  account: Address
  sign: (digest: Hex) => Promise<Hex>
  recipient: Address
  deadline: bigint
}): Promise<{ to: Address; data: Hex }> {
  const { executor, release, recipient, deadline } = args
  const digest = stablecoinWithdrawalRecoveryDigest({
    executor,
    chainId: args.chainId,
    withdrawalId: release.withdrawalId,
    recipient,
    deadline,
  })
  const data = encodeStablecoinWithdrawalRecover({
    args: release,
    recoverySalt: args.recoverySalt,
    account: args.account,
    signature: await args.sign(digest),
    recipient,
    deadline,
  })
  return { to: executor, data }
}
