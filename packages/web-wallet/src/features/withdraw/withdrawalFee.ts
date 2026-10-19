import { useEffect, useState } from "react"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readPlainWithdrawalFee } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"

const fees = new Map<string, Promise<bigint>>()

/**
 * The `FEE()` a deployment's plain withdrawal executor takes from each withdrawal. An immutable, so
 * one read serves the session; a failed read is dropped.
 */
export function withdrawalExecutorFee(tuple: OxideEnvTuple): Promise<bigint> {
  const executor = requireTupleField(tuple, "plainWithdrawalExecutor").toLowerCase()
  let read = fees.get(executor)
  if (!read) {
    read = readPlainWithdrawalFee(l1PublicClient(getConfig()), EthAddress.fromString(executor))
    read.catch(() => fees.delete(executor))
    fees.set(executor, read)
  }
  return read
}

/** The active deployment's executor fee. */
export async function activeWithdrawalFee(): Promise<bigint> {
  return withdrawalExecutorFee(await getOxideTuple(getConfig()))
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
