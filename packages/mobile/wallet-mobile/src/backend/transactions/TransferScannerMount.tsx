/**
 * Side-effect-only mount for the chain-native incoming-transfer ingest (`TransferEventScanner`).
 * Lifecycle mirrors `XmtpInboxReceiverDriverMount` (start when context ready, stop on background,
 * tick on active / pull-to-refresh, restart on account/network change). Independent of XMTP.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  ContactStorage,
  TransactionStorage,
  TransferEventScanner,
  createTagForwardResolver,
  createTransferEventSource,
  type IStorageAdapter,
  type TransferScanContext,
  useAccountContext,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"

import { createContactsByL2FromStorage } from "./contactsByL2"
import { hydrateCurrentWalletIdentity } from "../../profile/currentWalletIdentity"
import { resolveTagViaRegistry } from "../../platform/oxide/registryTagResolution"
import { registerReceiveCatchUp } from "../receiveCatchUp"
import { logger } from "@/utils/logger"

interface Props {
  asyncStorage: IStorageAdapter
}

export function TransferScannerMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  const scannerRef = useRef<TransferEventScanner | null>(null)

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress || !obsidionWallet) return

    let cancelled = false
    let unregisterCatchUp: (() => void) | null = null
    let started: { scanner: TransferEventScanner; context: TransferScanContext } | null = null
    let building = false

    const accountAddress = obsidionAccount.getAddress()?.toString()
    if (!accountAddress) return

    // Tracked from the first synchronous line so the build below can honour a backgrounding that
    // happened while it was still awaiting.
    let appState: AppStateStatus = AppState.currentState

    const build = async (): Promise<void> => {
      if (cancelled || started || building) return
      building = true
      try {
        const [token, identity] = await Promise.all([
          tokenService.fetchTokenInformation(),
          hydrateCurrentWalletIdentity({ l2Address: accountAddress }),
        ])
        if (cancelled || !identity.tag) return

        const contacts = createContactsByL2FromStorage(ContactStorage.get(asyncStorage))

        const scanner = new TransferEventScanner({
          source: createTransferEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress,
          }),
          storage: asyncStorage,
          transactionStore: TransactionStorage.get(asyncStorage),
          // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagViaRegistry),
          contacts,
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        })
        const context = { accountAddress, accountTag: identity.tag, networkId: rollupAddress }
        started = { scanner, context }
        scannerRef.current = scanner

        // Pull-to-refresh: one scan pass. order 1 runs after the driver's order-0 catch-up.
        unregisterCatchUp = registerReceiveCatchUp(() => scanner.tickNow(), 1)

        if (cancelled || appState === "background") return
        await scanner.start(context)
        if (cancelled) scanner.stop()
      } catch (err) {
        // Leave `started` null so the next foreground retries instead of going quiet for the session.
        logger.warn("[TransferScannerMount] start failed:", err)
      } finally {
        building = false
      }
    }

    // Subscribed before the build's awaits: a flip during that window would otherwise be invisible,
    // leaving the scanner polling in the background or never started at all.
    // Ignore `inactive` (Control Center, call banners — transient).
    const appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (cancelled) return
      appState = status
      if (status === "background") {
        started?.scanner.stop()
      } else if (status === "active") {
        if (started) {
          void started.scanner
            .start(started.context)
            .catch((err) => logger.warn("[TransferScannerMount] resume failed:", err))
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
  }, [tokenService, obsidionAccount, rollupAddress, obsidionWallet, asyncStorage])

  return null
}
