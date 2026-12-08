import { WalletError } from "@zkmoney/core/errors"
import type { PasskeyPolicy } from "@zkmoney/front-core/headless"
import type { FlowCancelled } from "./operations"

/**
 * Whether the user stopped a flow before anything was sent: a passkey prompt the front says was
 * closed, or a cancel.
 */
export const flowCancelled =
  (platform: { passkey: Pick<PasskeyPolicy, "isCancelled"> }): FlowCancelled =>
  (err) =>
    platform.passkey.isCancelled(err) || (err instanceof WalletError && err.code === "aborted")
