/**
 * ReorgBootMount — side-effect-only component that boot-wires the reorg layer:
 * ChainTipWatcher + ConfirmationTracker singletons over structural node adapters, the
 * reconcile pass on boot / foreground / deep-reorg, the PXE-anchor regression producer,
 * and the generation-freeze stand-down (rollupVersion vs the manifest-canonical
 * generation, the same source detectGenerations reads; checked once per reconcile run).
 * Paylink-claim and SIPA-sweep L1 re-checks are NOT wired here — their own mounts
 * already re-run on boot and foreground.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  ChainTipWatcher,
  ConfirmationTracker,
  SIPADepositStore,
  TransactionStorage,
  TxLifecycleService,
  TxRaceStorage,
  WithdrawalStorage,
  WithdrawalTrackingService,
  connectReconcileToWatcher,
  manifestCanonicalVersion,
  runFreezeSweep,
  runReorgReconcilePass,
  useAztecContext,
  type ConfirmationOutcome,
  type IStorageAdapter,
} from "@obsidion/front-core"
import { syncPXE } from "@obsidion/sdk"

import { AppNotificationStore, ReorgNotificationProducer } from "../../platform"

interface Props {
  asyncStorage: IStorageAdapter
}

export function ReorgBootMount({ asyncStorage }: Props): null {
  const { obsidionWallet } = useAztecContext()
  const watcherRef = useRef<ChainTipWatcher | null>(null)
  const trackerRef = useRef<ConfirmationTracker | null>(null)
  const runReconcileRef = useRef<(() => void) | null>(null)
  const freezeSweepRanRef = useRef(false)

  useEffect(() => {
    if (!obsidionWallet) return
    let cancelled = false
    const unsubs: Array<() => void> = []

    // Structural adapters: front-core takes receipts and headers as plain numbers/strings, so
    // branded node types are converted here. Chain tips ride the node's own L2Tips and pass
    // through untouched. Receipt hash conversion mirrors TxLifecycleBoot's TxHash.fromString probe.
    const tipNode = {
      getChainTips: () => obsidionWallet.node.getChainTips(),
      // no interval override anywhere in this mount: the derived slot cadence is the point
      getSlotDurationSeconds: async () =>
        (await obsidionWallet.node.getL1Constants()).slotDuration,
      getBlockHeader: async (n: number) => {
        const block = await obsidionWallet.node.getBlock(
          n as Parameters<typeof obsidionWallet.node.getBlock>[0],
        )
        if (!block) return undefined
        return {
          number: Number(block.number),
          hash: block.hash?.toString?.() ?? String(block.hash),
        }
      },
    }
    const receiptNode = {
      getTxReceipt: async (txHash: string) => {
        const { TxHash } = await import("@aztec/stdlib/tx")
        const receipt = await obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
        // executionResult is only set on mined receipts ("success" | "reverted").
        const exec = (receipt as { executionResult?: string }).executionResult
        return {
          status: receipt.status?.toString?.() ?? String(receipt.status),
          blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
          blockHash: receipt.blockHash?.toString?.(),
          executionResult: exec === "success" || exec === "reverted" ? exec : undefined,
        }
      },
    }

    const watcher = ChainTipWatcher.get({ node: tipNode })
    const tracker = ConfirmationTracker.get({
      node: receiptNode,
      transactionStorage: TransactionStorage.get(asyncStorage),
    })
    watcherRef.current = watcher
    trackerRef.current = tracker
    unsubs.push(tracker.connectWatcher(watcher))
    // The bare get() returns the singleton TxLifecycleBoot attaches; subscribe works
    // regardless of attach order.
    unsubs.push(tracker.registerLifecycleHandoff(TxLifecycleService.get()))

    // Reconcile, freeze-sweep, and tracker outcomes all ride the same alert path.
    const handleOutcome = (outcome: ConfirmationOutcome) =>
      ReorgNotificationProducer.getOrCreate({
        notificationStore: AppNotificationStore.get(asyncStorage),
        subscribeToOutcomes: (listener) => ConfirmationTracker.get().subscribe(listener),
      }).handleOutcome(outcome)

    // Freeze probe: rollupVersion drifting from this build's canonical generation
    // means the active generation froze. One mismatch only arms a pending signal (a lone
    // bad read must not terminal-fail every watched payment); a second consecutive
    // mismatch confirms — latched, no unfreeze — and runs the once-per-launch freeze
    // sweep so persisted rows get terminal demotes + exit-required notices even on a
    // cold launch into a frozen generation. A matching probe disarms; a probe error
    // keeps the latched state.
    let frozen = false
    let pendingFreezeSignal = false
    const isFrozen = async (): Promise<boolean> => {
      if (frozen) return true
      try {
        const info = await obsidionWallet.node.getNodeInfo()
        if (Number(info.rollupVersion) === manifestCanonicalVersion()) {
          pendingFreezeSignal = false
          return false
        }
        if (!pendingFreezeSignal) {
          pendingFreezeSignal = true
          return true // unconfirmed: skip the pass, don't freeze yet
        }
        frozen = true
        watcher.setFrozen(true)
        tracker.setFrozen(true)
        if (!freezeSweepRanRef.current) {
          freezeSweepRanRef.current = true
          await runFreezeSweep({
            transactionStorage: TransactionStorage.get(asyncStorage),
            withdrawalStorage: WithdrawalStorage.get(asyncStorage),
            onOutcome: handleOutcome,
          }).catch((err: unknown) => {
            console.warn("[ReorgBootMount] freeze sweep failed:", err)
          })
        }
      } catch {
        // probe failed — keep the latched state
      }
      return frozen
    }

    // Anchor-regression producer: the PXE's synced block going backwards across a
    // sync is a reorg signal. Divergence starts one past the regressed anchor.
    let lastPxeAnchor: number | undefined
    const reportAnchor = async () => {
      try {
        const pxe = obsidionWallet.pxe as {
          getSyncedBlockHeader?: () => Promise<{ getBlockNumber(): number }>
        }
        const header = await pxe.getSyncedBlockHeader?.()
        if (!header) return
        const anchor = Number(header.getBlockNumber())
        const prev = lastPxeAnchor
        lastPxeAnchor = anchor
        if (prev !== undefined && anchor < prev) watcher.reportAnchorRegression(anchor + 1)
      } catch {
        // anchor read unavailable — skip
      }
    }

    const runPass = async () => {
      if (cancelled || (await isFrozen())) return
      await runReorgReconcilePass({
        node: receiptNode,
        tracker,
        transactionStorage: TransactionStorage.get(asyncStorage),
        withdrawalStorage: WithdrawalStorage.get(asyncStorage),
        sipaDepositStore: SIPADepositStore.get(asyncStorage),
        raceStorage: TxRaceStorage.get(),
        // Withdrawal finalization re-check: re-arm the phase watcher; it re-reads the
        // burn receipt and $isWithdrawalSpent. Un-bootstrapped (sandbox / cold
        // manifest) throws into the pass's guarded catch.
        rerunWithdrawalFinalization: () => WithdrawalTrackingService.get().resumeAll(),
        kickPxeSync: () => syncPXE(obsidionWallet.pxe),
        onOutcome: handleOutcome,
      })
      await reportAnchor()
    }

    // One trailing-edge serialized runner shared by boot, foreground, and the watcher's
    // deep-reorg gate — overlapping triggers queue exactly one re-run instead of
    // interleaving receipt walks.
    let passRunning = false
    let passQueued = false
    const runPassSerialized = async () => {
      if (passRunning) {
        passQueued = true
        return
      }
      passRunning = true
      try {
        do {
          passQueued = false
          await runPass().catch((err) => {
            console.warn("[ReorgBootMount] reorg reconcile failed:", err)
          })
        } while (passQueued)
      } finally {
        passRunning = false
      }
    }
    runReconcileRef.current = () => void runPassSerialized()

    unsubs.push(connectReconcileToWatcher(watcher, runPassSerialized))
    watcher.start()
    tracker.start()
    runReconcileRef.current()

    return () => {
      cancelled = true
      runReconcileRef.current = null
      watcherRef.current = null
      trackerRef.current = null
      for (const unsub of unsubs) unsub()
      watcher.stop()
      tracker.stop()
    }
  }, [obsidionWallet, asyncStorage])

  // Foreground: restart the watch loops and reconcile; background: stop polling.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") {
        watcherRef.current?.start()
        trackerRef.current?.start()
        runReconcileRef.current?.()
      } else {
        watcherRef.current?.stop()
        trackerRef.current?.stop()
      }
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}
