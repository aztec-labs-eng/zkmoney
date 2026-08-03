/**
 * ReorgBootMount — side-effect-only component that boot-wires the reorg layer: one ReorgMonitor
 * over a structural receipt adapter, passes on boot / foreground plus the monitor's own tick while
 * foregrounded, and the generation-freeze stand-down (rollupVersion vs the manifest-canonical
 * generation, the same source detectGenerations reads; probed at each pass). Paylink-claim and
 * SIPA-sweep L1 re-checks are NOT wired here — their own mounts already re-run on boot and
 * foreground.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  ReorgMonitor,
  SIPADepositStore,
  TransactionStorage,
  TxRaceStorage,
  WithdrawalStorage,
  WithdrawalTrackingService,
  manifestCanonicalVersion,
  runFreezeSweep,
  useAztecContext,
  type ConfirmationOutcome,
  type IStorageAdapter,
  type ReorgNodeLike,
} from "@obsidion/front-core"
import { syncPXE } from "@obsidion/sdk"

import { AppNotificationStore, ReorgNotificationProducer } from "../../platform"

interface Props {
  asyncStorage: IStorageAdapter
}

export function ReorgBootMount({ asyncStorage }: Props): null {
  const monitorRef = useRef<ReorgMonitor | null>(null)

  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    if (!obsidionWallet) return

    // Structural adapter: front-core takes receipts as plain numbers/strings, so branded node
    // types are converted here. Hash conversion mirrors TxLifecycleBoot's TxHash.fromString probe.
    const receiptNode: ReorgNodeLike = {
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

    const handleOutcome = (outcome: ConfirmationOutcome) =>
      ReorgNotificationProducer.getOrCreate({
        notificationStore: AppNotificationStore.get(asyncStorage),
      }).handleOutcome(outcome)

    // Freeze probe: rollupVersion drifting from this build's canonical generation means the
    // active generation froze. One mismatch only arms a pending signal (a lone bad read must
    // not terminal-fail every watched payment); a second consecutive mismatch confirms —
    // latched, no unfreeze — and runs the once-per-launch freeze sweep so persisted rows get
    // terminal demotes + exit-required notices even on a cold launch into a frozen generation.
    // A matching probe disarms; a probe error keeps the latched state.
    let frozen = false
    let pendingFreezeSignal = false
    let freezeSweepRan = false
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
        monitor.setFrozen(true)
        if (!freezeSweepRan) {
          freezeSweepRan = true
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

    const monitor = new ReorgMonitor({
      node: receiptNode,
      transactionStorage: TransactionStorage.get(asyncStorage),
      withdrawalStorage: WithdrawalStorage.get(asyncStorage),
      sipaDepositStore: SIPADepositStore.get(asyncStorage),
      raceStorage: TxRaceStorage.get(),
      // Withdrawal finalization re-check: re-arm the phase watcher; it re-reads the burn
      // receipt and $isWithdrawalSpent. Un-bootstrapped (sandbox / cold manifest) throws into
      // the monitor's guarded catch.
      rerunWithdrawalFinalization: () => WithdrawalTrackingService.get().resumeAll(),
      kickPxeSync: () => syncPXE(obsidionWallet.pxe),
      isFrozen,
      onOutcome: handleOutcome,
    })
    monitorRef.current = monitor

    monitor.start()
    monitor.requestPass({ sideEffects: true })

    return () => {
      monitorRef.current = null
      monitor.stop()
    }
  }, [obsidionWallet, asyncStorage])

  // Foreground: restart the tick and reconcile; background: stop polling.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") {
        monitorRef.current?.start()
        monitorRef.current?.requestPass({ sideEffects: true })
      } else {
        monitorRef.current?.stop()
      }
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}
