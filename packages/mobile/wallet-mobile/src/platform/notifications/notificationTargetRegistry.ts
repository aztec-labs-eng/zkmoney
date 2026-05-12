import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import type {
  DepositRecord,
  TokenTransaction,
  WithdrawalRecord,
} from "@obsidion/front-core"
import type { AppNotificationEntry } from "./AppNotificationStore"

export interface NotificationTargetResolveContext {
  deposits?: DepositRecord[]
  withdrawals?: WithdrawalRecord[]
  /**
   * Active account's `TokenTransaction` list. Required by the
   * `transfer.txDetail` resolver to look up the row matching a given
   * `txHash`. Optional so existing bridge-only call sites that don't have
   * transactions in scope continue to typecheck.
   */
  transactions?: TokenTransaction[]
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
