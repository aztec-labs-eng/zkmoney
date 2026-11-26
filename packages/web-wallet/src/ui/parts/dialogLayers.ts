/**
 * An extension that answers WebAuthn inside the page (1Password, or Proton Pass through the wrapper
 * the page's lock kept aside) mounts its prompt in the topmost modal dialog. When that sheet
 * unmounts at hand-off the prompt goes with it before it can report closing, and the extension never
 * draws another: every later request hangs. While such a request is out, open sheets drop to
 * non-modal so the prompt mounts on the body. The wallet's entry builds one per page.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  extensionAnswersPasskeys,
  onPasskeyRequest,
} from "../../platform/auth/passkey/ceremony/passkeyCeremony"
import { createContext, useContext } from "react"

export interface DialogLayers {
  /** Reopens `layer` in the new mode whenever the mode changes, until the returned call. */
  add(layer: DialogLayer): () => void
  nonModal(): boolean
}

export type DialogLayer = { reopen: () => void }

export function createDialogLayers(): DialogLayers {
  const layers = new Set<DialogLayer>()
  let nonModal = false
  onPasskeyRequest((active, kept) => {
    const next = active && (kept || extensionAnswersPasskeys())
    if (next === nonModal) return
    nonModal = next
    // In show order, so reopened modals stack as they did.
    for (const layer of [...layers]) layer.reopen()
  })
  return {
    add(layer) {
      layers.add(layer)
      return () => void layers.delete(layer)
    },
    nonModal: () => nonModal,
  }
}

/** The wallet's entry provides its `DialogLayers` to every sheet under it. */
export const DialogLayersContext = createContext<DialogLayers | null>(null)

export function useDialogLayers(): DialogLayers {
  const layers = useContext(DialogLayersContext)
  if (!layers)
    throw new WalletError("invariant", "A sheet rendered outside the wallet's dialog layers")
  return layers
}
