import type { PasskeyPolicy } from "@obsidion/front-core"
import type { FlowCancelled } from "@obsidion/wallet-features/operations/operations"

/**
 * Whether the user stopped a flow before anything was sent: a passkey prompt the front says was
 * closed, or a cancel.
 */
export const flowCancelled =
  (platform: { passkey: Pick<PasskeyPolicy, "isCancelled"> }): FlowCancelled =>
  (err) =>
    platform.passkey.isCancelled(err) || (err instanceof Error && err.message === "Cancelled")
