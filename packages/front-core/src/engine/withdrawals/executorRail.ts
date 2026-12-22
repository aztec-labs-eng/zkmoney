/** Whether a burn's route runs on its deployment's `MultiStepExecutor`, and on what terms. */
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { EXECUTOR_SWAP_ADAPTERS, type ExecutorRouteDeployment } from "@obsidion/sdk"
import type { Address } from "viem"
import { requireTupleField } from "../registration/registrationFacts"

/** The page's read of the executor a burn from `tuple` runs a route on. */
export interface MultiStepExecutorReads {
  /** The `MultiStepExecutor` of `tuple`'s deployment; undefined where it has none. */
  multiStepExecutor(tuple: OxideEnvTuple): Promise<MultiStepExecutor | undefined>
}

/** A route on the executor: where it runs, and the protocol fee its payload pays the fee jar. */
export interface ExecutorRail {
  deployment: ExecutorRouteDeployment
  /** The protocol fee, in the burned token's units. */
  fee: bigint
}

/**
 * The executor a burn from `tuple` runs a route through, where it has every adapter in `adapters`;
 * undefined otherwise. An executor's deployment without a fee jar, or without a fee for its token,
 * refuses with `config.invalid`.
 */
export async function executorRail(
  chain: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
  adapters: readonly string[],
): Promise<ExecutorRail | undefined> {
  const executor = await chain.multiStepExecutor(tuple)
  if (!executor || !adapters.every((kind) => executor.adapters[kind])) return undefined
  const fee = tuple.bridgeKey === undefined ? undefined : WITHDRAWAL_FEES[tuple.bridgeKey]
  if (!tuple.feeJar || fee === undefined) {
    throw new WalletError("config.invalid", "No withdrawal fee jar or fee for this deployment")
  }
  return {
    fee,
    deployment: {
      executor,
      portal: requireTupleField(tuple, "portal") as Address,
      token: requireTupleField(tuple, "token") as Address,
      feeJar: tuple.feeJar as Address,
    },
  }
}

/** The key of the one bridge whose token the ETH swap takes: DAI's. */
const ETH_PAYOUT_BRIDGE = "dai"

/**
 * The executor a burn from `tuple` pays out ETH through; undefined on a deployment that can't, for
 * lack of an executor, one of the swap's adapters or a fee jar.
 */
export async function ethPayoutRail(
  chain: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail | undefined> {
  if (tuple.bridgeKey !== ETH_PAYOUT_BRIDGE || !tuple.feeJar) return undefined
  return executorRail(chain, tuple, EXECUTOR_SWAP_ADAPTERS)
}

/** {@link ethPayoutRail}, refusing a deployment without it. */
export async function requireEthPayoutRail(
  chain: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail> {
  const rail = await ethPayoutRail(chain, tuple)
  if (!rail) throw new WalletError("config.invalid", "No ETH payout for this deployment")
  return rail
}
