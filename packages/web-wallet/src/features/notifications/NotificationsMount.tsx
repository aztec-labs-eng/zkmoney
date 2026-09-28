/**
 * Side-effect-only mount for in-app notifications: registers the shared producers (bridge,
 * transfer-receive, paylink-claimed, reorg) and runs the reorg monitor while the tab is visible.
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
  useAztecContext,
} from "@obsidion/front-core"
import { endpointDigest, tryNormalizeEndpoint } from "../../config/endpointOverrides"
import { getConfig } from "../../config/env"
import { fireEvent } from "../../lib/analytics"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { whenVisibilityChanges } from "../../platform/visibilityScheduler"
import { usePxeBoot } from "../../ui/PxeBoot"
import { bridgeActivityFeed, sipaProcessingObserver } from "../deposit/sipaProcessing"
import { registerReorgMonitor, retireReorgMonitor } from "./reorgMonitorHandle"

export function NotificationsMount(): null {
  const { obsidionWallet } = useAztecContext()
  const { monitor } = usePxeBoot()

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
    producers.register(
      TransferReceiveNotificationProducer.getOrCreate({ notificationStore, accountTransactions }),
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
        currentAccount: () => loadWalletIdentity()?.address ?? null,
        processing: sipaProcessingObserver(),
      }),
    )
    producers.start()
    return () => producers.stop()
  }, [])

  useEffect(() => {
    if (!obsidionWallet) return
    const producer = ReorgNotificationProducer.getOrCreate({
      notificationStore: AppNotificationStore.get(webStorage),
    })
    const reorgEvent = (outcome: "prune_vetoed" | "evidence_lost" | "prune_unknown") =>
      fireEvent("node_chain_check", { check_phase: "reorg", check_outcome: outcome })
    const { nodeUrl } = getConfig()
    const reorg = createReorgMonitor({
      wallet: obsidionWallet,
      storage: webStorage,
      // The L1 gate on transaction rows rides the boot's chain monitor; an unverified boot has none.
      chain: monitor ? { monitor } : undefined,
      // Every node, the default included: a binding proves a block, not that this node placed the
      // payment in it, so a rolled default proves its rows again.
      bindingScope: nodeUrl ? endpointDigest(tryNormalizeEndpoint(nodeUrl) ?? nodeUrl) : undefined,
      // The gate's verdicts are counted; the producer sees the outcomes it always has, a lost
      // evidence reading as the demotion it is.
      onOutcome: (outcome) => {
        if (outcome.type === "vetoed") return reorgEvent("prune_vetoed")
        if (outcome.type === "held") {
          if (outcome.reason === "read-failed") reorgEvent("prune_unknown")
          return
        }
        if (outcome.type === "evidence-lost") {
          reorgEvent("evidence_lost")
          return producer.handleOutcome({ type: "demoted", txHash: outcome.txHash })
        }
        producer.handleOutcome(outcome)
      },
    })
    registerReorgMonitor(reorg)
    // A pass costs a receipt read per watched payment, and nothing reads the result until the tab
    // is looked at again; returning to it runs a side-effect pass before the loop resumes.
    const unwatch = whenVisibilityChanges({
      onShow: () => {
        reorg.start()
        reorg.requestPass({ sideEffects: true })
      },
      onHide: () => reorg.stop(),
    })
    // Disposed, not stopped: a pass still walking must not outlive the mount unreachable.
    return () => {
      unwatch()
      retireReorgMonitor(reorg)
    }
  }, [obsidionWallet, monitor])

  return null
}
