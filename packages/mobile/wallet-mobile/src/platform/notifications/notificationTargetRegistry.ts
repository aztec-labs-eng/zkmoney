import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import type { Transaction } from "@obsidion/front-core"
import type { AppNotificationEntry } from "./AppNotificationStore"

export interface NotificationTargetResolveContext {
  /**
   * Active account's `Transaction` list (full union — token, faucet,
   * contract-call, etc.). Required by the `transfer.txDetail` resolver
   * to look up the row matching a given `txHash`; that resolver filters
   * down to `TokenTransaction` with `action: "receive"` internally.
   * Optional so existing bridge-only call sites continue to typecheck.
   * (The bridge resolver reads the SIPA store singleton directly and
   * needs no context.)
   */
  transactions?: Transaction[]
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
