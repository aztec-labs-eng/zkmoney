import { requireTupleField } from "../registration/registrationFacts"
import type { QueryEntry } from "../runtime/query"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address } from "viem"

export interface ExecutorReads {
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
}

export type WithdrawalPayout = "stablecoin" | "plain"

const PAYOUT_EXECUTOR = {
  stablecoin: "stablecoinWithdrawalExecutor",
  plain: "plainWithdrawalExecutor",
} as const satisfies Record<WithdrawalPayout, keyof OxideEnvTuple>

export async function withdrawalExecutor(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
  payout: WithdrawalPayout,
): Promise<WithdrawalExecutor> {
  const executor = await reads
    .withdrawalExecutorAt(requireTupleField(tuple, PAYOUT_EXECUTOR[payout]) as Address, "plain")
    .read()
  assertExecutorServesPortal(executor, requireTupleField(tuple, "portal") as Address)
  return executor
}

export async function withdrawalExecutorFee(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
  payout: WithdrawalPayout,
): Promise<bigint> {
  return (await withdrawalExecutor(reads, tuple, payout)).fee
}

export async function activeWithdrawalFee(reads: {
  activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor>
}): Promise<bigint> {
  return (await reads.activeWithdrawalExecutor.read()).fee
}
