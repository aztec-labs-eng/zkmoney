/**
 * WalletSyncCoordinator — the one owner of the wallet's chain view. Each pass of its
 * `TransferEventScanner` (the only reader that syncs PXE) reads the private balances at the same
 * anchor and writes them to the balance store: Main's token, and any other the source reads
 * (Savings' shares). The UI renders from that store; nothing else in the app syncs PXE to read a
 * balance. The `transferScan` runtime task runs the passes.
 *
 * Every "refresh now" in the app wakes that task: a caller through the session's transfer scan
 * (`engine/transferScan.ts`), a send or withdrawal terminalising through the store watches below.
 * The watches diff terminal keys so pending-row progress writes never trigger a sync, and skip
 * receive rows because those are written by the pass itself. A write that moves the balance but no
 * `Transfer` event (a claimed deposit) reads the balance alone instead (`readBalanceCoalesced`),
 * which never waits behind a scan pass.
 *
 * Its first published balance reaches `firstBalance`; its first pass to reach head, `historyAtHead`.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { type WalletBalanceRead, type WalletSyncSource, TokenActionEnum } from "@obsidion/sdk"
import type { Transaction } from "../../../types/transactions"
import type { WithdrawalRecord } from "../bridge/types"
import type { ReadonlyStore } from "../../../engine/store/store"
import type { RecordSet } from "../../../engine/store/persistentStore"
import type { Milestones } from "../../../engine/runtime/milestones"
import type { BalanceStore } from "../../../engine/balances/balances"
import { WalletError } from "../../../engine/errors"
import {
  TransferEventScanner,
  type TransferEventScannerOptions,
  type TransferScanContext,
  type TransferScanPass,
} from "./TransferEventScanner"

export interface WalletSyncCoordinatorOptions
  extends Omit<TransferEventScannerOptions, "onSynced" | "onCaughtUp"> {
  source: WalletSyncSource
  balance: {
    store: Pick<BalanceStore, "write">
    scope: string
    /** Main's token: the balance every snapshot must carry, and the one boot waits for. */
    tokenAddress: string
  }
  /**
   * The newest activity rows and every pending one: a new terminal send among them, or a pending
   * row that leaves them wherever it settled, triggers a refresh.
   */
  transactions?: ReadonlyStore<RecordSet<Transaction>>
  /** Withdrawals live in their own store; a record leaving `submitting` triggers a refresh. */
  withdrawals?: ReadonlyStore<{ records: readonly WithdrawalRecord[]; hydrated: boolean }>
  milestones?: Pick<Milestones, "mark">
}

/** How the coordinator reaches the task that runs its passes. */
export interface SyncLink {
  /** Runs a full pass; settles once a pass begun after the call ends. */
  wake(): Promise<void>
}

export class WalletSyncCoordinator {
  private readonly opts: WalletSyncCoordinatorOptions
  private readonly scanner: TransferEventScanner
  private balanceRead: Promise<boolean> | null = null
  private balanceReadQueued: Promise<boolean> | null = null
  private passesRunning = 0

  constructor(options: WalletSyncCoordinatorOptions) {
    this.opts = options
    this.scanner = new TransferEventScanner({
      ...options,
      onSynced: async (anchor, read) => {
        await this.writeBalances(read, anchor)
        options.milestones?.mark("firstBalance")
      },
      onCaughtUp: () => options.milestones?.mark("historyAtHead"),
    })
  }

  /** One scan pass, then a warm-up of the payment's contracts at the anchor it leaves. */
  async pass(context: TransferScanContext, opts: TransferScanPass = {}): Promise<boolean> {
    this.passesRunning++
    try {
      return await this.scanner.pass(context, opts)
    } finally {
      // Once per anchor in the wallet, so an idle pass's call costs one header read.
      if (--this.passesRunning === 0 && !opts.signal?.aborted) this.opts.source.warm?.()
    }
  }

  /** When the read the anchor step holds back falls due, by the page's `now`. */
  readDueAt(): number | undefined {
    return this.scanner.readDueAt()
  }

  /** Wakes `link` on a new terminal send or a withdrawal leaving `submitting`. Returns the detach. */
  attach(link: SyncLink): () => void {
    const wake = () => void link.wake()
    const off: (() => void)[] = []
    const { transactions, withdrawals } = this.opts
    if (transactions) {
      const seen = grows()
      const left = shrinks()
      const check = () => {
        const rows = transactions.get()
        if (!rows.loaded) return
        // Both baselines move on every snapshot; a send that settles is in both, and wakes once.
        const sent = seen(terminalKeys(rows.records))
        const settled = left(pendingKeys(rows.records))
        if (sent || settled) wake()
      }
      off.push(transactions.subscribe(check))
      check()
    }
    if (withdrawals) {
      const seen = grows()
      const check = () => {
        const list = withdrawals.get()
        if (list.hydrated && seen(advancedKeys(list.records))) wake()
      }
      off.push(withdrawals.subscribe(check))
      check()
    }
    return () => {
      for (const stop of off) stop()
    }
  }

  /**
   * One read in flight plus one trailing, so a burst of claims costs at most two reads. A caller
   * joins only a read that has not started, so its read always begins after the call.
   */
  readBalanceCoalesced(): Promise<boolean> {
    if (this.balanceReadQueued) return this.balanceReadQueued
    if (!this.balanceRead) return (this.balanceRead = this.runBalanceRead())
    this.balanceReadQueued = this.balanceRead.then(noop, noop).then(() => {
      this.balanceReadQueued = null
      return (this.balanceRead = this.runBalanceRead())
    })
    return this.balanceReadQueued
  }

  private runBalanceRead(): Promise<boolean> {
    return this.readBalanceNow().finally(() => {
      this.balanceRead = null
    })
  }

  private async writeBalances(
    { balances, readAt }: Partial<WalletBalanceRead> = {},
    anchor: number,
  ): Promise<boolean> {
    const { store, scope, tokenAddress } = this.opts.balance
    if (balances?.[tokenAddress] === undefined)
      throw new WalletError("balance.unread", "wallet snapshot omitted its balance")
    let stored = false
    for (const [token, value] of Object.entries(balances)) {
      const main = token === tokenAddress
      const wrote = await store.write(
        scope,
        token,
        value,
        anchor,
        readAt?.[token],
        // Named, Main's cached read shows on the next boot before the token builds.
        main ? WALLET_TOKEN_SYMBOL : undefined,
      )
      if (main) stored = wrote
    }
    return stored
  }

  /** Whether Main's balance was stored, not passed over for a newer read. */
  private async readBalanceNow(): Promise<boolean> {
    const { anchorBlock, ...read } = await this.opts.source.readBalanceSnapshot()
    const stored = await this.writeBalances(read, anchorBlock)
    // A running pass warms when it ends; a warm-up now would queue ahead of its reads.
    if (this.passesRunning === 0) this.opts.source.warm?.()
    return stored
  }
}

const noop = () => {}

/** Whether a snapshot holds a key the last one lacked; the first only baselines. */
function grows(): (current: Set<string>) => boolean {
  let previous: Set<string> | undefined
  return (current) => {
    const grew = previous !== undefined && [...current].some((key) => !previous!.has(key))
    previous = current
    return grew
  }
}

/** Whether a key of the previous set is gone from the current one. */
function shrinks(): (current: Set<string>) => boolean {
  let previous: Set<string> | undefined
  return (current) => {
    const shrank = previous !== undefined && [...previous].some((key) => !current.has(key))
    previous = current
    return shrank
  }
}

function pendingKeys(txs: readonly Transaction[]): Set<string> {
  const out = new Set<string>()
  for (const tx of txs) if (tx.status === "pending") out.add(tx.id)
  return out
}

function terminalKeys(txs: readonly Transaction[]): Set<string> {
  const out = new Set<string>()
  for (const tx of txs) {
    if (tx.status === "pending") continue
    if ("action" in tx && tx.action === TokenActionEnum.RECEIVE) continue
    out.add(tx.txHash || tx.id)
  }
  return out
}

function advancedKeys(records: readonly WithdrawalRecord[]): Set<string> {
  const out = new Set<string>()
  for (const r of records) if (r.phase !== "submitting") out.add(r.l2TxHash || r.localId)
  return out
}
