import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { QueryEntry } from "../../../engine/query"
import { requireTupleField } from "../../../oxide/oxideTupleField"

/** The page's read of the terms of the withdrawal executor at an address. */
export interface ExecutorReads {
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
}

/** The executor a deployment's burns pay, checked to serve the deployment's portal. */
export async function withdrawalExecutor(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
  kind: WithdrawalExecutorKind = "plain",
): Promise<WithdrawalExecutor> {
  const executor = await reads
    .withdrawalExecutorAt(requireTupleField(tuple, "plainWithdrawalExecutor") as Address, kind)
    .read()
  assertExecutorServesPortal(executor, requireTupleField(tuple, "portal") as Address)
  return executor
}

/** The `FEE()` a deployment's plain withdrawal executor takes from each withdrawal. */
export async function withdrawalExecutorFee(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
): Promise<bigint> {
  return (await withdrawalExecutor(reads, tuple)).fee
}

/** The active deployment's executor fee. */
export async function activeWithdrawalFee(reads: {
  activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor>
}): Promise<bigint> {
  return (await reads.activeWithdrawalExecutor.read()).fee
}
