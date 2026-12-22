import { requireTupleField } from "../registration/registrationFacts"
import type { QueryEntry } from "../runtime/query"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import { getAddress, type Address } from "viem"
import { executorRail, type ExecutorRail, type MultiStepExecutorReads } from "./executorRail"

/** The page's read of the withdrawal executor at an address. */
export interface ExecutorReads {
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
}

/**
 * Which fee-charging executor of a deployment a burn's terms come from: the stablecoin withdrawal executor's for a
 * payout it runs, the plain one's for a burn whose route names its own terms.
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

/** What a direct burn to its recipient pays on a deployment: the executor, its fee and who takes it. */
export interface DirectPayout extends Pick<WithdrawalExecutor, "address" | "fee" | "beneficiary"> {
  /** The route's rail on the `MultiStepExecutor`; absent on a deployment that has none. */
  rail?: ExecutorRail
}

/**
 * How `tuple`'s deployment pays a direct burn: on its `MultiStepExecutor`. A deployment the page
 * reads none for, such as the retired one an old link burns on, pays through its stablecoin
 * withdrawal executor.
 */
export async function directPayout(
  reads: ExecutorReads & MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<DirectPayout> {
  const rail = await executorRail(reads, tuple, [])
  if (!rail) {
    const { address, fee, beneficiary } = await withdrawalExecutor(reads, tuple, "stablecoin")
    return { address, fee, beneficiary }
  }
  const { deployment, fee } = rail
  return {
    address: getAddress(deployment.executor.address),
    fee,
    beneficiary: deployment.feeJar,
    rail,
  }
}

/** The fee a direct burn from the active deployment pays. */
export async function activeWithdrawalFee(reads: {
  activeWithdrawalExecutor: QueryEntry<Pick<WithdrawalExecutor, "fee">>
}): Promise<bigint> {
  return (await reads.activeWithdrawalExecutor.read()).fee
}
