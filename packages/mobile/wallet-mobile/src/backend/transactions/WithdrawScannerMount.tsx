/**
 * Side-effect-only mount rebuilding withdrawal records from the account's own `Withdraw` events
 * (`WithdrawEventScanner`). Lifecycle mirrors `TransferScannerMount`: start when context is ready,
 * stop on background, restart on foreground, tick on pull-to-refresh.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  WithdrawEventScanner,
  WithdrawalStorage,
  WithdrawalTrackingService,
  createWithdrawEventSource,
  type IStorageAdapter,
  type WithdrawScanContext,
  useAccountContext,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"

import { registerReceiveCatchUp } from "../receiveCatchUp"
import { logger } from "@/utils/logger"

interface Props {
  asyncStorage: IStorageAdapter
}

export function WithdrawScannerMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  const scannerRef = useRef<WithdrawEventScanner | null>(null)

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress || !obsidionWallet) return

    let cancelled = false
    let unregisterCatchUp: (() => void) | null = null
    let started: { scanner: WithdrawEventScanner; context: WithdrawScanContext } | null = null
    let building = false

    const accountAddress = obsidionAccount.getAddress()?.toString()
    if (!accountAddress) return

    let appState: AppStateStatus = AppState.currentState

    const build = async (): Promise<void> => {
      if (cancelled || started || building) return
      building = true
      try {
        const token = await tokenService.fetchTokenInformation()
        if (cancelled) return

        const scanner = new WithdrawEventScanner({
          source: createWithdrawEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress,
          }),
          storage: asyncStorage,
          store: WithdrawalStorage.get(asyncStorage),
          tokenSymbol: token.symbol,
          masterSecret: () => getSecretKey(),
          onRebuilt: (record) => WithdrawalTrackingService.get().watch(record),
        })
        const context = { accountAddress, networkId: rollupAddress }
        started = { scanner, context }
        scannerRef.current = scanner

        unregisterCatchUp = registerReceiveCatchUp(() => scanner.tickNow(), 2)

        if (cancelled || appState === "background") return
        await scanner.start(context)
        if (cancelled) scanner.stop()
      } catch (err) {
        logger.warn("[WithdrawScannerMount] start failed:", err)
      } finally {
        building = false
      }
    }

    const appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (cancelled) return
      appState = status
      if (status === "background") {
        started?.scanner.stop()
      } else if (status === "active") {
        if (started) {
          void started.scanner
            .start(started.context)
            .catch((err) => logger.warn("[WithdrawScannerMount] resume failed:", err))
        } else {
          void build()
        }
      }
    })

    void build()

    return () => {
      cancelled = true
      appStateSub.remove()
      unregisterCatchUp?.()
      scannerRef.current?.stop()
      scannerRef.current = null
    }
  }, [tokenService, obsidionAccount, getSecretKey, rollupAddress, obsidionWallet, asyncStorage])

  return null
}
