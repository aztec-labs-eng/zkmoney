import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { extensionAnswersPasskeys, type TabRequestSink } from "@obsidion/passkey-web"
import { createContext, useContext } from "react"

export interface DialogLayers {
  nonModal: ReadonlyStore<boolean>
  passkeyRequest: TabRequestSink
}

export function createDialogLayers(): DialogLayers {
  const nonModal = memoryStore(false)
  return {
    nonModal: nonModal.readonly,
    passkeyRequest: (request) =>
      nonModal.set(request !== undefined && (request.kept || extensionAnswersPasskeys())),
  }
}

export const DialogLayersContext = createContext<DialogLayers | null>(null)

export function useDialogLayers(): DialogLayers {
  const layers = useContext(DialogLayersContext)
  if (!layers)
    throw new WalletError("invariant", "A sheet rendered outside the wallet's dialog layers")
  return layers
}
