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
  AppNotificationStore,
  BridgeNotificationProducer,
  GroupLedgerNotificationProducer,
  GroupLedgerStore,
  NotificationProducerRegistry,
  PaylinkClaimedNotificationProducer,
  PotInviteNotificationProducer,
  PotSignatureNotificationProducer,
  PotActivityNotificationProducer,
  PotStatusStore,
  PotSignatureStore,
  PendingRegistrationStore,
  RegistrationNotificationProducer,
  ReorgNotificationProducer,
  RequestStorage,
  SIPADepositStore,
  TransactionStorage,
  TransferReceiveNotificationProducer,
  createReorgMonitor,
  normalizeTag,
  getActiveNetworkId,
  loadTransferScanJoined,
  useAztecContext,
} from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { listGroups } from "../group/groupStore"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { knownPotContexts } from "../paylink/potRoster"
import { decodeSplitFragment, splitMemberIndex } from "../paylink/splitLink"
import { whenVisibilityChanges } from "../../platform/visibilityScheduler"
import { bridgeActivityFeed, sipaProcessingObserver } from "../deposit/sipaProcessing"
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
      producers.register(
        PotActivityNotificationProducer.getOrCreate({
          notificationStore,
          statuses: PotStatusStore.get(webStorage),
          myIndex: (snapshot) => {
            const me = loadWalletIdentity()?.address
            return me ? splitMemberIndex(decodeSplitFragment(snapshot.fragment), me) : -1
          },
          who: (snapshot, memberIndex) => {
            const tag = decodeSplitFragment(snapshot.fragment).memberTags?.[memberIndex]
            const clean = tag ? normalizeTag(tag) : undefined
            return clean ? `@${clean}` : `Member ${memberIndex + 1}`
          },
          decimals: () => tokenDecimalsForNetwork(getConfig().network),
        }),
      )
    }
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
    // A pass costs a receipt read per watched payment, and nothing reads the result until the tab
    // is looked at again; returning to it runs a side-effect pass before the loop resumes.
    const unwatch = whenVisibilityChanges({
      onShow: () => {
        monitor.start()
        monitor.requestPass({ sideEffects: true })
      },
      onHide: () => monitor.stop(),
    })
    return () => {
      unwatch()
      monitor.stop()
    }
  }, [obsidionWallet])

  return null
}
