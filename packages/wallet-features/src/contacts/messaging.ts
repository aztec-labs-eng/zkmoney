import { WalletError } from "@obsidion/core/errors"
import type { ServiceState } from "@obsidion/front-core/headless"

export type MessagingState = "starting" | "ready" | "unsupported" | "failed"

export function messagingState(client: ServiceState<unknown>): MessagingState {
  if (client.status === "ready") return "ready"
  if (client.status === "pending") return "starting"
  const unsupported =
    client.error instanceof WalletError && client.error.code === "messaging.unsupported"
  return unsupported ? "unsupported" : "failed"
}
