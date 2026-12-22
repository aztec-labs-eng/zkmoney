import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type PageChainCore } from "@obsidion/front-core/headless"
import { erc20Abi, type Address } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { FrozenWithdrawalSource } from "@obsidion/sdk"
import type { FrozenExitRuntime } from "../withdraw/frozenExitRun"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"

export interface WithdrawableSource {
  source: OxideEnvTuple
  savings: boolean
  open(tipRecipient?: Address): ReturnType<typeof createWebMetadataMigration>
  registration(): ReturnType<typeof createWebMetadataMigration>
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const withdrawable = memoryStore<readonly WithdrawableSource[]>([])
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let published: readonly WithdrawableSource[] = []
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const unrefundable = new Set<string>()
const skipKey = (portal: string) => portal.toLowerCase()

export function setWithdrawableSources(next: readonly WithdrawableSource[]): void {
  published = next
  const now = withdrawable.get()
  const shown = next.filter((s) => !unrefundable.has(skipKey(s.source.portal)))
  const key = (list: readonly WithdrawableSource[]) =>
    list.map((s) => s.source.portal.toLowerCase()).join(",")
  if (key(now) !== key(shown)) withdrawable.set(shown)
}

export function skipUnrefundableSource(source: OxideEnvTuple): void {
  unrefundable.add(skipKey(source.portal))
  setWithdrawableSources(published)
}

export function withdrawableSourceFor(portal: string): WithdrawableSource | undefined {
  return published.find((s) => s.source.portal.toLowerCase() === portal.toLowerCase())
}

export const withdrawableSources = withdrawable.readonly

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const withdrawals = memoryStore(0)

export function noteOldVersionWithdrawn(): void {
  withdrawals.set(withdrawals.get() + 1)
}

export const oldVersionWithdrawals = withdrawals.readonly

export interface OldVersionExit {
  runtime: FrozenExitRuntime
  lock: <T>(fn: () => Promise<T>) => Promise<T>
  lockNow: <T>(fn: () => Promise<T>) => Promise<T>
  symbol: string
  decimals: number
}

export async function openOldVersionExit(
  page: { chain: Pick<PageChainCore, "l1Client"> },
  { source, open }: Pick<WithdrawableSource, "source" | "open">,
  recipient?: Address,
): Promise<OldVersionExit> {
  const client = page.chain.l1Client()
  const token = bridgeUnderlying(source) as Address
  const [session, symbol, decimals] = await Promise.all([
    open(recipient),
    client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  ])
  if (!(session.source instanceof FrozenWithdrawalSource))
    throw new WalletError("withdraw.sourceNotFrozen")
  return {
    runtime: session.source.runtime,
    lock: session.lock,
    lockNow: session.lockNow,
    symbol,
    decimals,
  }
}
