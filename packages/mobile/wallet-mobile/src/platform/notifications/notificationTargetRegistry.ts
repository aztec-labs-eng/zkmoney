import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import type { WithdrawalRecord } from "../bridge/types"
import type { DepositRecord } from "../deposits/DepositStore"
import type { AppNotificationEntry } from "./AppNotificationStore"

export interface NotificationTargetResolveContext {
  deposits?: DepositRecord[]
  withdrawals?: WithdrawalRecord[]
}

export type ResolvedNotificationTarget =
  | { type: "txDetail"; detail: NativeTxDetailDTO }
  | { type: string; [key: string]: unknown }

export type NotificationTargetResolver = (
  notification: AppNotificationEntry,
  context: NotificationTargetResolveContext,
) => ResolvedNotificationTarget | null

export class NotificationTargetRegistry {
  private resolvers = new Map<string, NotificationTargetResolver>()

  register(type: string, resolver: NotificationTargetResolver): void {
    this.resolvers.set(type, resolver)
  }

  unregister(type: string): void {
    this.resolvers.delete(type)
  }

  reset(): void {
    this.resolvers.clear()
  }

  resolve(
    notification: AppNotificationEntry,
    context: NotificationTargetResolveContext,
  ): ResolvedNotificationTarget | null {
    const resolver = this.resolvers.get(notification.target.type)
    return resolver ? resolver(notification, context) : null
  }
}

export const notificationTargetRegistry = new NotificationTargetRegistry()

export function resolveNotificationTarget(
  notification: AppNotificationEntry,
  context: NotificationTargetResolveContext,
): ResolvedNotificationTarget | null {
  return notificationTargetRegistry.resolve(notification, context)
}
