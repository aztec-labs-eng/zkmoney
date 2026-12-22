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
 * The deployment's stablecoin withdrawal executor, checked to serve its portal. It reads as a plain one: it has the
 * same `FEE`, `PORTAL` and `BENEFICIARY`.
 */
export async function withdrawalExecutor(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
): Promise<WithdrawalExecutor> {
  const address = requireTupleField(tuple, "stablecoinWithdrawalExecutor") as Address
  const executor = await reads.withdrawalExecutorAt(address, "plain").read()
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
    const { address, fee, beneficiary } = await withdrawalExecutor(reads, tuple)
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
