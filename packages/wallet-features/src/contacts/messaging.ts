import { WalletError } from "@obsidion/core/errors"
import type { ServiceState } from "@obsidion/front-core/headless"

/** Where messaging stands, as the messaging banner shows it. */
export type MessagingState = "starting" | "ready" | "unsupported" | "failed"

/** Where messaging stands: a view's Selector over the account's client Service. */
export function messagingState(client: ServiceState<unknown>): MessagingState {
  if (client.status === "ready") return "ready"
  if (client.status === "pending") return "starting"
  const unsupported =
    client.error instanceof WalletError && client.error.code === "messaging.unsupported"
  return unsupported ? "unsupported" : "failed"
}
