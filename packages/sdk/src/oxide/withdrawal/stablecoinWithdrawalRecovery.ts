// A USDC or USDT payout's way back when its swap cannot pay: `StablecoinWithdrawalExecutor.recover` releases the
// withdrawal itself and pays its DAI, less the prover tip and the fee, to the recipient the recovery account signs for.
import {
  encodeStablecoinWithdrawalRecover,
  stablecoinWithdrawalRecoveryDigest,
} from "@oxide/l1-contracts/stablecoin_withdrawal/recovery.js"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import type { Address, Hex } from "viem"

export async function buildStablecoinWithdrawalRecoverCall(args: {
  executor: Address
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
