import { requireTupleField } from "../registration/registrationFacts"
import type { QueryEntry } from "../runtime/query"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address } from "viem"

/** The page's read of the withdrawal executor at an address. */
export interface ExecutorReads {
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
}

/**
 * Which of a deployment's executors a burn pays: the stablecoin withdrawal executor for a burn to its recipient, the
 * plain one for an escrow leg's burn and a backup funding.
 */
export type WithdrawalPayout = "stablecoin" | "plain"

const PAYOUT_EXECUTOR = {
  stablecoin: "stablecoinWithdrawalExecutor",
  plain: "plainWithdrawalExecutor",
} as const satisfies Record<WithdrawalPayout, keyof OxideEnvTuple>

/**
 * The executor a deployment's `payout` burns pay, checked to serve the deployment's portal. Both executors read as
 * plain: the stablecoin one has the same `FEE`, `PORTAL` and `BENEFICIARY`.
 */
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

/** The `FEE()` the executor of a deployment's `payout` burns takes from each withdrawal. */
export async function withdrawalExecutorFee(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
  payout: WithdrawalPayout,
): Promise<bigint> {
  return (await withdrawalExecutor(reads, tuple, payout)).fee
}

/** The fee of the active deployment's stablecoin withdrawal executor, which a burn to its recipient pays. */
export async function activeWithdrawalFee(reads: {
  activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor>
}): Promise<bigint> {
  return (await reads.activeWithdrawalExecutor.read()).fee
}
