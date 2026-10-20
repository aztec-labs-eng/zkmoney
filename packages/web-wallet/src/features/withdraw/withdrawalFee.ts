import { useEffect, useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertExecutorServesPortal,
  readWithdrawalExecutor,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import { readSkyFactoryPortals, type SkyFactoryPortals } from "@obsidion/front-core"
import { getAddress, type Address } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"

const executors = new Map<string, Promise<WithdrawalExecutor>>()
const factoryPortals = new Map<string, Promise<SkyFactoryPortals>>()

/**
 * The terms of the withdrawal executor at `address`. Immutables, so one read serves the session; a
 * failed read is dropped.
 */
export function withdrawalExecutorAt(
  address: Address,
  kind: WithdrawalExecutorKind = "plain",
): Promise<WithdrawalExecutor> {
  const key = `${kind}:${getAddress(address)}`
  let read = executors.get(key)
  if (!read) {
    read = readWithdrawalExecutor(l1PublicClient(getConfig()), address, kind)
    read.catch(() => executors.delete(key))
    executors.set(key, read)
  }
  return read
}

/** The portals a Sky escrow factory's escrows deposit into; immutables, read once per session. */
export function skyFactoryPortalsAt(factory: Address): Promise<SkyFactoryPortals> {
  const key = getAddress(factory)
  let read = factoryPortals.get(key)
  if (!read) {
    read = readSkyFactoryPortals(l1PublicClient(getConfig()), factory)
    read.catch(() => factoryPortals.delete(key))
    factoryPortals.set(key, read)
  }
  return read
}

/** The executor a deployment's burns pay, checked to serve the deployment's portal. */
export async function withdrawalExecutor(
  tuple: OxideEnvTuple,
  kind: WithdrawalExecutorKind = "plain",
): Promise<WithdrawalExecutor> {
  const executor = await withdrawalExecutorAt(
    requireTupleField(tuple, "plainWithdrawalExecutor") as Address,
    kind,
  )
  assertExecutorServesPortal(executor, requireTupleField(tuple, "portal") as Address)
  return executor
}

/** The `FEE()` a deployment's plain withdrawal executor takes from each withdrawal. */
export async function withdrawalExecutorFee(tuple: OxideEnvTuple): Promise<bigint> {
  return (await withdrawalExecutor(tuple)).fee
}

/** The active deployment's executor. */
export async function activeWithdrawalExecutor(): Promise<WithdrawalExecutor> {
  return withdrawalExecutor(await getOxideTuple(getConfig()))
}

/** The active deployment's executor fee. */
export async function activeWithdrawalFee(): Promise<bigint> {
  return (await activeWithdrawalExecutor()).fee
}

/** {@link activeWithdrawalFee} for a render; undefined until it lands, or while `enabled` is false. */
export function useActiveWithdrawalFee(enabled = true): bigint | undefined {
  const [fee, setFee] = useState<bigint>()
  useEffect(() => {
    if (!enabled) return
    let live = true
    activeWithdrawalFee().then(
      (value) => live && setFee(value),
      (err) => console.warn("[withdrawalFee] executor fee read failed", err),
    )
    return () => {
      live = false
    }
  }, [enabled])
  return fee
}
