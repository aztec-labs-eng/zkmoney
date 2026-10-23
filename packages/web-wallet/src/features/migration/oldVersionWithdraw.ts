/**
 * Withdraw in place of the upgrade: refund everything a frozen old version holds for the account to
 * the user's own L1 address. The user's L1 wallet submits each refund and pays its gas, so no relayer
 * and no sponsorship on this version is needed.
 */
import { useSyncExternalStore } from "react"
import { erc20Abi, type Address } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { FrozenMetadataMigrationSource } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import type { L1ExitChannel } from "../deposit/sipaRecovery"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"

/** A frozen old version with refundable funds. */
export interface WithdrawableSource {
  source: OxideEnvTuple
  /** The source's migration session, which holds its refund runtime. */
  open(): ReturnType<typeof createWebMetadataMigration>
}

const withdrawable = createExternalState<readonly WithdrawableSource[]>([])

/** Published by the migration check: frozen old versions with funds and no upgrade run. */
export function setWithdrawableSources(next: readonly WithdrawableSource[]): void {
  const now = withdrawable.get()
  const key = (list: readonly WithdrawableSource[]) =>
    list.map((s) => s.source.portal.toLowerCase()).join(",")
  if (key(now) !== key(next)) withdrawable.set(next)
}

export function useWithdrawableSources(): readonly WithdrawableSource[] {
  return useSyncExternalStore(withdrawable.subscribe, withdrawable.get)
}

const withdrawals = createExternalState(0)

/** A withdrawal ended: the migration check reads the old versions again. */
export function noteOldVersionWithdrawn(): void {
  withdrawals.set(withdrawals.get() + 1)
}

/** Changes after each withdrawal. */
export function useOldVersionWithdrawals(): number {
  return useSyncExternalStore(withdrawals.subscribe, withdrawals.get)
}

export interface OldVersionWithdrawal {
  source: OxideEnvTuple
  /** Paid in the L1 token the source portal holds. */
  amount: bigint
  symbol: string
  decimals: number
  transactions: number
  approvals: number
  withdraw(
    channel: L1ExitChannel,
    opts: {
      onApproval?: (approved: number, total: number) => void
      /** Before each refund goes to the wallet. */
      onSend?: () => void
    },
  ): Promise<void>
}

/** Reads what each source refunds, ready to withdraw. */
export async function openOldVersionWithdrawals(
  sources: readonly WithdrawableSource[],
): Promise<OldVersionWithdrawal[]> {
  const client = l1PublicClient(getConfig())
  const out: OldVersionWithdrawal[] = []
  for (const { source, open } of sources) {
    const session = await open()
    const refunds = session.source
    if (!(refunds instanceof FrozenMetadataMigrationSource))
      throw new Error("This version's funds can't be withdrawn yet")
    const token = bridgeUnderlying(source) as Address
    const [quote, symbol, decimals] = await Promise.all([
      refunds.withdrawalQuote(),
      client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    ])
    out.push({
      source,
      ...quote,
      symbol,
      decimals,
      withdraw: (channel, opts) =>
        session.lock(() =>
          refunds.withdraw(
            channel.target,
            async (operation) => {
              opts.onSend?.()
              const hash = await channel.sendTransaction(
                operation.target.toString() as Address,
                `0x${operation.calldata.toString("hex")}`,
              )
              if (!(await channel.waitForReceipt(hash)))
                throw new Error(`Refund transaction ${hash} reverted. Nothing moved. Try again.`)
            },
            opts.onApproval,
          ),
        ),
    })
  }
  return out
}
