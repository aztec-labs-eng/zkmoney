import { readyValue } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { requireTupleField } from "../../config/oxideTuple"
import type { PageChain } from "../../session/pageChain"
import { useSession } from "../../session/session"

type ExecutorReads = Pick<PageChain, "withdrawalExecutorAt">
type ActiveReads = Pick<PageChain, "withdrawalExecutorAt" | "oxideTuple">

/** The executor a deployment's burns pay, checked to serve the deployment's portal. */
export async function withdrawalExecutor(
  reads: ExecutorReads,
  tuple: OxideEnvTuple,
  kind: WithdrawalExecutorKind = "plain",
): Promise<WithdrawalExecutor> {
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const executor = await readyValue(
    reads.withdrawalExecutorAt(
      requireTupleField(tuple, "plainWithdrawalExecutor") as Address,
      kind,
    ),
  )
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

/** The active deployment's executor. */
export async function activeWithdrawalExecutor(reads: ActiveReads): Promise<WithdrawalExecutor> {
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  return withdrawalExecutor(reads, await readyValue(reads.oxideTuple))
}

/** The active deployment's executor fee. */
export async function activeWithdrawalFee(reads: ActiveReads): Promise<bigint> {
  return (await activeWithdrawalExecutor(reads)).fee
}

/** {@link activeWithdrawalFee} for a render; undefined until it lands, or while `enabled` is false. */
export function useActiveWithdrawalFee(enabled = true): bigint | undefined {
  const [fee, setFee] = useState<bigint>()
  const { chain } = useSession().page
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!enabled) return
    let live = true
    activeWithdrawalFee(chain).then(
      (value) => live && setFee(value),
      (err) => console.warn("[withdrawalFee] executor fee read failed", err),
    )
    return () => {
      live = false
    }
  }, [enabled, chain])
  return fee
}
