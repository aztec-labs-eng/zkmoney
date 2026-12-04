/**
 * An extension that answers WebAuthn inside the page (1Password, or Proton Pass through the wrapper
 * the page's lock kept aside) mounts its prompt in the topmost modal dialog. When that sheet
 * unmounts at hand-off the prompt goes with it before it can report closing, and the extension never
 * draws another: every later request hangs. While such a request is out, open sheets drop to
 * non-modal so the prompt mounts on the body. The wallet's entry builds one per page.
 */
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { extensionAnswersPasskeys, type TabRequestSink } from "@obsidion/passkey-web"
import { createContext, useContext } from "react"

export interface DialogLayers {
  /** Whether open sheets show non-modal. A sheet reopens in the new mode when it changes. */
  nonModal: ReadonlyStore<boolean>
  /** The tab's passkey request, which every passkey ceremony on the page reports here. */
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

/** The wallet's entry provides its `DialogLayers` to every sheet under it. */
export const DialogLayersContext = createContext<DialogLayers | null>(null)

export function useDialogLayers(): DialogLayers {
  const layers = useContext(DialogLayersContext)
  if (!layers)
    throw new WalletError("invariant", "A sheet rendered outside the wallet's dialog layers")
  return layers
}
