// Store + producers live in @obsidion/front-core; this module adds the SwiftUI tx-detail resolvers.
export {
  APP_NOTIFICATION_LIMIT,
  APP_NOTIFICATION_STORAGE_KEY,
  AppNotificationStore,
  BridgeNotificationProducer,
  NotificationProducerRegistry,
  PaylinkClaimedNotificationProducer,
  ReorgNotificationProducer,
  SnapshotNotificationProducer,
  TransferReceiveNotificationProducer,
  reorgNotificationInput,
  toNativeNotificationDTO,
} from "@obsidion/front-core"
export type {
  AppNotificationEntry,
  AppNotificationSeverity,
  AppNotificationTarget,
  BridgeNotificationFeed,
  BridgeNotificationTarget,
  CreateAppNotificationInput,
  CreateAppNotificationResult,
  NativeNotificationProjection,
  NotificationFeed,
  NotificationProducer,
  PaylinkClaimedNotificationProducerOptions,
  PaylinkClaimedNotificationTarget,
  ReorgNotificationProducerOptions,
  ReorgNotificationTarget,
  TransferNotificationTarget,
  TransferReceiveNotificationProducerOptions,
} from "@obsidion/front-core"
export {
  buildReceiveTxDetailDTO,
  registerTransferNotificationTargets,
  resolveTransferNotificationTarget,
} from "./transferNotificationTarget"
export {
  buildPaylinkClaimTxDetailDTO,
  registerPaylinkClaimedNotificationTargets,
  resolvePaylinkClaimedTarget,
} from "./paylinkClaimedNotificationTarget"
export {
  buildReorgTxDetailDTO,
  registerReorgNotificationTargets,
  resolveReorgNotificationTarget,
} from "./reorgNotificationTarget"
export {
  NotificationTargetRegistry,
  notificationTargetRegistry,
  resolveNotificationTarget,
} from "./notificationTargetRegistry"
export type {
  NotificationTargetResolveContext,
  NotificationTargetResolver,
  ResolvedNotificationTarget,
} from "./notificationTargetRegistry"
