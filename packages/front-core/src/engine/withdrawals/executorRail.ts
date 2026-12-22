import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { EXECUTOR_SWAP_ADAPTERS, type ExecutorRouteDeployment } from "@obsidion/sdk"
import type { Address } from "viem"
import { requireTupleField } from "../registration/registrationFacts"

export interface MultiStepExecutorReads {
  multiStepExecutor(tuple: OxideEnvTuple): Promise<MultiStepExecutor | undefined>
}

export interface ExecutorRail {
  deployment: ExecutorRouteDeployment
  fee: bigint
}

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

const ETH_PAYOUT_BRIDGE = "dai"

export async function ethPayoutRail(
  chain: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail | undefined> {
  if (tuple.bridgeKey !== ETH_PAYOUT_BRIDGE || !tuple.feeJar) return undefined
  return executorRail(chain, tuple, EXECUTOR_SWAP_ADAPTERS)
}

export async function requireEthPayoutRail(
  chain: MultiStepExecutorReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail> {
  const rail = await ethPayoutRail(chain, tuple)
  if (!rail) throw new WalletError("config.invalid", "No ETH payout for this deployment")
  return rail
}
