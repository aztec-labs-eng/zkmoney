/**
 * Side-effect-only mount for in-app notifications: registers the shared producers (bridge,
 * transfer-receive, paylink-claimed, reorg, and the pot/group lifecycle) and runs the reorg monitor
 * while the tab is visible.
 *
 * The pot and group producers read stores this layer owns the index for, so their roster, name and
 * viewer-tag readers are supplied here.
 */

import { useEffect } from "react"
import {
  ActivityFeed,
  AppNotificationStore,
  BridgeNotificationProducer,
  EncryptedStorageAdapter,
  GroupLedgerNotificationProducer,
  GroupLedgerStore,
  NotificationProducerRegistry,
  PaylinkClaimedNotificationProducer,
  PotInviteNotificationProducer,
  PotSignatureNotificationProducer,
  PotSignatureStore,
  ReorgNotificationProducer,
  RequestStorage,
  SIPADepositStore,
  TransactionStorage,
  TransferReceiveNotificationProducer,
  TxRaceStorage,
  createReorgMonitor,
  normalizeTag,
  useAztecContext,
} from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { MskWebCryptoProvider } from "../../platform/storage/MskWebCryptoProvider"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { listGroups } from "../group/groupStore"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { knownPotContexts } from "../paylink/potRoster"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

export function NotificationsMount(): null {
  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    const notificationStore = AppNotificationStore.get(webStorage)
    const accountTransactions = () =>
      TransactionStorage.get(webStorage)
        .getTransactions()
        .catch(() => null)
    const producers = NotificationProducerRegistry.get()
    producers.register(
      BridgeNotificationProducer.get(
        ActivityFeed.get(SIPADepositStore.get(webStorage), getWithdrawalStore()),
        notificationStore,
        { liveRows: true },
      ),
    )
    producers.register(
      TransferReceiveNotificationProducer.getOrCreate({ notificationStore, accountTransactions }),
    )
    producers.register(
      PaylinkClaimedNotificationProducer.getOrCreate({ notificationStore, accountTransactions }),
    )
    producers.register(ReorgNotificationProducer.getOrCreate({ notificationStore }))
    if (getConfig().splitLinksEnabled) {
      const myTag = () => normalizeTag(loadWalletIdentity()?.handle ?? "") ?? ""
      producers.register(
        PotInviteNotificationProducer.getOrCreate({
          notificationStore,
          requests: RequestStorage.get(webStorage),
          myTag,
        }),
      )
      producers.register(
        GroupLedgerNotificationProducer.getOrCreate({
          notificationStore,
          ledger: GroupLedgerStore.get(webStorage),
          groups: async () =>
            listGroups(accountLocalStorage).map((g) => ({
              groupId: g.groupId,
              ...(g.name ? { name: g.name } : {}),
            })),
          myTag,
          decimals: () => tokenDecimalsForNetwork(getConfig().network),
        }),
      )
      producers.register(
        PotSignatureNotificationProducer.getOrCreate({
          notificationStore,
          signatures: PotSignatureStore.get(webStorage),
          pots: () => knownPotContexts(accountLocalStorage),
          myTag,
        }),
      )
    }
    producers.start()
    return () => producers.stop()
  }, [])

  // A pre-submit send left by a closed tab never advances on its own; fail it once per page load.
  useEffect(() => {
    TransactionStorage.get(webStorage)
      .failInterruptedSends()
      .catch((err) => console.warn("[NotificationsMount] could not fail interrupted sends:", err))
  }, [])

  useEffect(() => {
    if (!obsidionWallet) return
    // TxRaceStorage encrypts the replacement tx hash. This mount sits inside
    // UnlockGate (MSK unlocked), so the singleton can be constructed before createReorgMonitor's
    // no-arg get().
    TxRaceStorage.get(
      new EncryptedStorageAdapter(
        webStorage,
        new MskWebCryptoProvider(getAuthService(), "pending-store"),
      ),
    )
    const monitor = createReorgMonitor({ wallet: obsidionWallet, storage: webStorage })
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        monitor.start()
        monitor.requestPass({ sideEffects: true })
      } else {
        monitor.stop()
      }
    }
    onVisibility()
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      monitor.stop()
    }
  }, [obsidionWallet])

  return null
}
