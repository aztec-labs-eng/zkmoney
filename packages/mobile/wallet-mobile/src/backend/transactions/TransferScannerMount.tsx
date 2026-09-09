/**
 * Side-effect-only mount for the wallet's chain sync (`WalletSyncCoordinator`: incoming-transfer
 * ingest plus the balance read on each synced tick). Lifecycle mirrors
 * `XmtpInboxReceiverDriverMount` (start when context ready, stop on background, restart on
 * account/network change); pull-to-refresh reaches it through `loadAssets`. Independent of XMTP.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  BalanceStorage,
  ContactStorage,
  TransactionStorage,
  WalletSyncCoordinator,
  WithdrawalStorage,
  balanceScope,
  createTagForwardResolver,
  createWalletSyncSource,
  type IStorageAdapter,
  type TransferScanContext,
  useAccountContext,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"

import { createContactsByL2FromStorage } from "./contactsByL2"
import { hydrateCurrentWalletIdentity } from "../../profile/currentWalletIdentity"
import { resolveTagViaRegistry } from "../../platform/oxide/registryTagResolution"
import { logger } from "@/utils/logger"

interface Props {
  asyncStorage: IStorageAdapter
}

export function TransferScannerMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet, currentNetwork } = useAztecContext()

  const coordinatorRef = useRef<WalletSyncCoordinator | null>(null)

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress || !obsidionWallet || !currentNetwork)
      return

    let cancelled = false
    let started: { coordinator: WalletSyncCoordinator; context: TransferScanContext } | null = null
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
        if (cancelled) return

        const contacts = createContactsByL2FromStorage(ContactStorage.get(asyncStorage))

        const transactionStore = TransactionStorage.get(asyncStorage)
        const coordinator = new WalletSyncCoordinator({
          source: createWalletSyncSource({
            readBalance: () => tokenService.readBalanceAssumingSynced(),
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress,
          }),
          storage: asyncStorage,
          transactionStore,
          // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagViaRegistry),
          contacts,
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
          balance: {
            store: BalanceStorage.get(asyncStorage),
            scope: balanceScope(
              currentNetwork.type,
              tokenService.account.getCompleteAddress().toString(),
            ),
            tokenAddress: token.address,
          },
          transactions: transactionStore,
          withdrawals: WithdrawalStorage.get(asyncStorage),
        })
        // Nameless accounts still receive; the tag is display-only, so fall back to the address.
        const context = {
          accountAddress,
          accountTag: identity.tag || accountAddress,
          networkId: rollupAddress,
        }
        started = { coordinator, context }
        coordinatorRef.current = coordinator

        if (cancelled || appState === "background") return
        await coordinator.start(context)
        if (cancelled) coordinator.stop()
      } catch (err) {
        // Leave `started` null so the next foreground retries instead of going quiet for the session.
        logger.warn("[TransferScannerMount] start failed:", err)
      } finally {
        building = false
      }
    }

    // Subscribed before the build's awaits: a flip during that window would otherwise be invisible,
    // leaving the coordinator polling in the background or never started at all.
    // Ignore `inactive` (Control Center, call banners — transient).
    const appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (cancelled) return
      appState = status
      if (status === "background") {
        started?.coordinator.stop()
      } else if (status === "active") {
        if (started) {
          void started.coordinator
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
      coordinatorRef.current?.stop()
      coordinatorRef.current = null
    }
  }, [tokenService, obsidionAccount, rollupAddress, obsidionWallet, currentNetwork, asyncStorage])

  return null
}
