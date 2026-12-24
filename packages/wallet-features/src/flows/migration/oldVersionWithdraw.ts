/**
 * Withdraw in place of the upgrade: refund everything a frozen old version holds for the account to
 * the user's own L1 address. The user's L1 wallet submits each refund and pays its gas, so no relayer
 * and no sponsorship on this version is needed.
 */
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type PageChainCore } from "@obsidion/front-core/headless"
import { erc20Abi, type Address } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { FrozenWithdrawalSource } from "@obsidion/sdk"
import type { FrozenExitRuntime } from "../withdraw/frozenExitRun"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"

/** A frozen old version with refundable funds. */
export interface WithdrawableSource {
  source: OxideEnvTuple
  /** A Savings source, which refunds sUSDS shares. */
  savings: boolean
  /**
   * The source's migration session, which holds its refund runtime. Its refunds name
   * `tipRecipient` to take the source's subsidy; without one the session only reads.
   */
  open(tipRecipient?: Address): ReturnType<typeof createWebMetadataMigration>
  /** This version's registration run, which claims the account's name here. */
  registration(): ReturnType<typeof createWebMetadataMigration>
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const withdrawable = memoryStore<readonly WithdrawableSource[]>([])
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let published: readonly WithdrawableSource[] = []
// Set while a started withdrawal shows its screen.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let held = false
// Portals none of whose funds a relayed refund takes: too little to be worth a relay, or a note above
// the portal's cap. A page serves one account.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const unrefundable = new Set<string>()
const skipKey = (portal: string) => portal.toLowerCase()

/** Published by the migration check: frozen old versions with funds and no upgrade run. */
export function setWithdrawableSources(next: readonly WithdrawableSource[]): void {
  published = next
  if (held) return
  const now = withdrawable.get()
  const shown = next.filter((s) => !unrefundable.has(skipKey(s.source.portal)))
  const key = (list: readonly WithdrawableSource[]) =>
    list.map((s) => s.source.portal.toLowerCase()).join(",")
  if (key(now) !== key(shown)) withdrawable.set(shown)
}

/**
 * Whether a relayed refund takes any of the funds on `portal`. Withdraw offers only a source where one
 * does, because an offered source stands in for this version's own Withdraw.
 */
export function setSourceRefundable(portal: string, refundable: boolean): void {
  if (refundable) unrefundable.delete(skipKey(portal))
  else unrefundable.add(skipKey(portal))
  setWithdrawableSources(published)
}

/**
 * Keeps the offer as it is until the returned function runs, so a started withdrawal keeps its screen
 * whatever it leaves behind.
 */
export function holdWithdrawableSources(): () => void {
  held = true
  return () => {
    held = false
    setWithdrawableSources(published)
  }
}

/** The published source for `portal`, including one Withdraw does not offer. */
export function withdrawableSourceFor(portal: string): WithdrawableSource | undefined {
  return published.find((s) => s.source.portal.toLowerCase() === portal.toLowerCase())
}

/** What Withdraw offers: the published sources, less those no relayed refund takes funds from. */
export const withdrawableSources = withdrawable.readonly

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const withdrawals = memoryStore(0)

/** A withdrawal ended: the migration check reads the old versions again. */
export function noteOldVersionWithdrawn(): void {
  withdrawals.set(withdrawals.get() + 1)
}

/** Changes after each withdrawal. */
export const oldVersionWithdrawals = withdrawals.readonly

export interface OldVersionExit {
  runtime: FrozenExitRuntime
  /** The upgrade run's lock, so a withdrawal never refunds the funds a run plans. */
  lock: <T>(fn: () => Promise<T>) => Promise<T>
  /** `lock`, refused with `migration.sourceBusy` while a run holds it. */
  lockNow: <T>(fn: () => Promise<T>) => Promise<T>
  /** The L1 token the source portal refunds. */
  symbol: string
  decimals: number
}

/** A source's refund runtime. Without `recipient`, which submits each refund, it only reads. */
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
