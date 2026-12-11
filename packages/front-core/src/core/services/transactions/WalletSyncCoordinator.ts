/**
 * WalletSyncCoordinator — the one owner of the wallet's chain view. Each pass of its
 * `TransferEventScanner` (the only reader that syncs PXE) reads the private balances at the same
 * anchor and writes them to the balance store: Main's token, and any other the source reads
 * (Savings' shares). The UI renders from that store; nothing else in the app syncs PXE to read a
 * balance. The `transferScan` runtime task runs the passes.
 *
 * Every "refresh now" in the app wakes that task through the session's transfer scan
 * (`engine/transferScan.ts`). A write that moves the balance but no `Transfer` event (a claimed
 * deposit) reads the balance alone instead (`readBalanceCoalesced`), which never waits behind a
 * scan pass.
 *
 * Its first published balance reaches `firstBalance`; its first pass to reach head, `historyAtHead`.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { WalletBalanceRead, WalletSyncSource } from "@obsidion/sdk"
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
  milestones?: Pick<Milestones, "mark">
}

export class WalletSyncCoordinator {
  private readonly opts: WalletSyncCoordinatorOptions
  private readonly scanner: TransferEventScanner
  private balanceRead: Promise<boolean> | null = null
  private balanceReadQueued: Promise<boolean> | null = null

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

  /** One scan pass. */
  pass(context: TransferScanContext, opts: TransferScanPass = {}): Promise<boolean> {
    return this.scanner.pass(context, opts)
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
    return this.writeBalances(read, anchorBlock)
  }
}

const noop = () => {}
