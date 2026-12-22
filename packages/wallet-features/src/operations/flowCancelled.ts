import { WalletError } from "@obsidion/core/errors"
import type { PasskeyPolicy } from "@obsidion/front-core/headless"
import type { FlowCancelled } from "./operations"

export const flowCancelled =
  (platform: { passkey: Pick<PasskeyPolicy, "isCancelled"> }): FlowCancelled =>
  (err) =>
    platform.passkey.isCancelled(err) || (err instanceof WalletError && err.code === "aborted")
