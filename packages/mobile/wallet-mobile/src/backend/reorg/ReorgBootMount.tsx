/**
 * ReorgBootMount — side-effect-only component owning the reorg monitor's lifecycle: passes on
 * boot / foreground plus the monitor's own tick while foregrounded, stopped in the background.
 * The monitor itself (receipt adapter, stores, freeze stand-down, notification outcomes) is
 * front-core's createReorgMonitor. Paylink-claim and SIPA-sweep L1 re-checks are NOT wired here —
 * their own mounts already re-run on boot and foreground.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  createReorgMonitor,
  useAztecContext,
  type IStorageAdapter,
  type ReorgMonitor,
} from "@obsidion/front-core"

interface Props {
  asyncStorage: IStorageAdapter
}

export function ReorgBootMount({ asyncStorage }: Props): null {
  const monitorRef = useRef<ReorgMonitor | null>(null)

  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    if (!obsidionWallet) return
    const monitor = createReorgMonitor({ wallet: obsidionWallet, storage: asyncStorage })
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
