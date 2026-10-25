/**
 * "Pay from zk.money": the account claims its name on this version, then its sponsored broadcasts
 * send every old-version refund to an address the user names, private and with no ETH. A name claim
 * that spends no funds comes with the free upgrade, so until it lands this route is closed.
 */
import type { Address, Hex } from "viem"
import type { WithdrawableSource } from "../migration/oldVersionWithdraw"

export type ZkMoneyExitStage = "preparing" | "sending"

export interface ZkMoneyExit {
  /** What the relayers take from the refunds, in total. */
  fee(sources: readonly WithdrawableSource[]): Promise<bigint>
  /** Claims the name if it is not claimed, then broadcasts every refund to `to`. */
  run(
    sources: readonly WithdrawableSource[],
    to: Address,
    onStage: (stage: ZkMoneyExitStage) => void,
  ): Promise<{ sent: bigint; left: bigint; hash?: Hex }>
}

/** The route, or undefined while it is closed. */
export function zkMoneyExit(): ZkMoneyExit | undefined {
  return undefined
}
