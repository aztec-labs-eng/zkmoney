import type { QueryEntry } from "../runtime/query"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address } from "viem"
import { executorRail, type ExecutorRail, type MultiStepExecutorReads } from "./executorRail"

/** What a direct burn to its recipient pays on a deployment: the executor, its fee and who takes it. */
export interface DirectPayout {
  /** The deployment's `MultiStepExecutor`. */
  address: Address
  /** What it takes from the withdrawal, in the asset's base units. */
  fee: bigint
  beneficiary: Address
  rail: ExecutorRail
}

/**
 * How `tuple`'s deployment pays a direct burn: on its `MultiStepExecutor`. A deployment without one
 * refuses with `config.invalid`.
 */
export async function directPayout(
  reads: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<DirectPayout> {
  const rail = await executorRail(reads, tuple, [])
  if (!rail) throw new WalletError("config.invalid", "No withdrawal executor for this deployment")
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
  activeWithdrawalExecutor: QueryEntry<Pick<DirectPayout, "fee">>
}): Promise<bigint> {
  return (await reads.activeWithdrawalExecutor.read()).fee
}
