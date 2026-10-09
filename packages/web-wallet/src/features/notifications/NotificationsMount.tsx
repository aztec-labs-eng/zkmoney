/**
 * Side-effect-only mount for in-app notifications: registers the shared producers (bridge,
 * transfer-receive, paylink-claimed, reorg) and runs the reorg monitor and invite poll while the tab is visible.
 */

import { useEffect } from "react"
import {
  AppNotificationStore,
  BridgeNotificationProducer,
  NotificationProducerRegistry,
  PaylinkClaimedNotificationProducer,
  PendingRegistrationStore,
  RegistrationNotificationProducer,
  ReorgNotificationProducer,
  SIPADepositStore,
  TransactionStorage,
  TransferReceiveNotificationProducer,
  createReorgMonitor,
  getActiveNetworkId,
  loadTransferScanJoined,
  useAztecContext,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { whenVisibilityChanges } from "../../platform/visibilityScheduler"
import { bridgeActivityFeed, sipaProcessingObserver } from "../deposit/sipaProcessing"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { accountServiceFor } from "../onboarding/oxideOnboarding"
import { inviteCreditNotice } from "./inviteCreditNotice"

async function inviteStatus() {
  const secretKey = await getAuthService().getSecretKey()
  if (!secretKey) throw new Error("wallet is locked")
  return accountServiceFor(getConfig(), { secretKey }).inviteStatus()
}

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
      BridgeNotificationProducer.get(bridgeActivityFeed(), notificationStore, { liveRows: true }),
    )
    const joined = async () => {
      const identity = loadWalletIdentity()
      const networkId = getActiveNetworkId()
      if (!identity || !networkId) return undefined
      return loadTransferScanJoined(webStorage, { accountAddress: identity.address, networkId })
    }
    producers.register(
      TransferReceiveNotificationProducer.getOrCreate({
        notificationStore,
        accountTransactions,
        joined,
      }),
    )
    producers.register(
      PaylinkClaimedNotificationProducer.getOrCreate({ notificationStore, accountTransactions }),
    )
    producers.register(ReorgNotificationProducer.getOrCreate({ notificationStore }))
    producers.register(
      RegistrationNotificationProducer.getOrCreate({
        notificationStore,
        pendingStore: PendingRegistrationStore.get(webStorage),
        sipaStore: SIPADepositStore.get(webStorage),
        withdrawalStore: getWithdrawalStore(),
        currentAccount: () => loadWalletIdentity()?.address ?? null,
        processing: sipaProcessingObserver(),
      }),
    )
    producers.start()
    return () => producers.stop()
  }, [])

  useEffect(() => {
    if (!obsidionWallet) return
    const monitor = createReorgMonitor({ wallet: obsidionWallet, storage: webStorage })
    const account = loadWalletIdentity()?.address
    const invites = account
      ? inviteCreditNotice({
          account,
          status: inviteStatus,
          notificationStore: AppNotificationStore.get(webStorage),
          storage: webStorage,
        })
      : undefined
    // A pass costs a receipt read per watched payment, and nothing reads the result until the tab
    // is looked at again; returning to it runs a side-effect pass before the loop resumes.
    const unwatch = whenVisibilityChanges({
      onShow: () => {
        monitor.start()
        monitor.requestPass({ sideEffects: true })
        invites?.show()
      },
      onHide: () => {
        monitor.stop()
        invites?.hide()
      },
    })
    return () => {
      unwatch()
      monitor.stop()
      invites?.hide()
    }
  }, [obsidionWallet])

  return null
}
