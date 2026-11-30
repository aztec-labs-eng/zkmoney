/**
 * The connect landing's flow: it takes the tab's connect stash once, previews its packet, and adds
 * the contact only on the user's explicit "Add contact" (AE10). The stash and the messaging client
 * are the web's, so they reach it as deps.
 */
import { toFailure, WalletError, type ErrorCode } from "@obsidion/core/errors"
import { CONNECT_BACK_VERSION } from "@obsidion/sdk"
import {
  accountContacts,
  decodeInline,
  memoryStore,
  type Navigate,
  type Page,
  type Session,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import type { ConnectStash } from "../../connectStash"
import {
  confirmConnect,
  previewConnect,
  stashToPayload,
  type ConnectConfirmDeps,
  type ConnectConfirmResult,
  type ConnectPreview,
  type ConnectPreviewResult,
} from "./connectReceive"
import {
  connectReceiveTransition,
  type ConnectReceiveEvent,
  type ConnectReceiveState,
} from "./connectReceiveTransition"
import { verifyTag } from "./registryResolution"

export interface ConnectReceiveDeps {
  /** Takes the tab's connect stash, which it gives once. */
  takeStash(): ConnectStash | null
  preview(stash: ConnectStash): Promise<ConnectPreviewResult>
  confirm(preview: ConnectPreview): Promise<ConnectConfirmResult>
  platform: Pick<WalletPlatform, "errors">
}

/** What only the web has: the tab's stash, and the live messaging client's connect-back. */
export interface ConnectReceiveWeb {
  takeStash(): ConnectStash | null
  /** Absent while this tab holds no client: no connect-back goes. */
  sendConnectBack(): ConnectConfirmDeps["sendConnectBack"]
}

/** The flow's services from the session it runs in. */
export function connectReceiveFlowDeps(
  session: Pick<Session, "contacts" | "identity"> & { page: Page },
  web: ConnectReceiveWeb,
): ConnectReceiveDeps {
  const own = () => session.identity.get().value
  return {
    takeStash: web.takeStash,
    preview: (stash) =>
      previewConnect(stashToPayload(stash), {
        decodeInline,
        verifyTag: (tag) => verifyTag(session.page, tag),
        ownTag: own()?.handle,
        ownL2Address: own()?.address,
      }),
    confirm: (preview) =>
      confirmConnect(preview, {
        addOrMergeContact: (entry) => accountContacts(session).addOrMergeContact(entry),
        sendConnectBack: web.sendConnectBack(),
        connectBackVersion: CONNECT_BACK_VERSION,
        ownTag: own()?.handle,
      }),
    platform: session.page.platform,
  }
}

/** What the flow reads from the latest render. */
export interface ConnectReceiveInputs {
  navigate: Navigate
}

export function openConnectReceiveFlow(
  deps: ConnectReceiveDeps,
  latest: () => ConnectReceiveInputs,
) {
  const { errors } = deps.platform
  const state = memoryStore<ConnectReceiveState>({ sheet: { kind: "loading" }, adding: false })
  const s = () => state.get()
  const dispatch = (event: ConnectReceiveEvent) => state.set(connectReceiveTransition(s(), event))
  const refused = (code: ErrorCode, context: string) => {
    const error = new WalletError(code)
    errors.report(error, context, { message: errors.message(error) })
  }
  /** The latest start's: a replayed start keeps the first one's preview. */
  let shown: AbortSignal | undefined
  let taken = false

  const preview = async (stash: ConnectStash) => {
    try {
      const result = await deps.preview(stash)
      if (shown?.aborted) return
      if (result.kind === "error") refused(result.code, "contacts:connect-preview")
      dispatch({ type: "previewed", result })
    } catch (error) {
      if (shown?.aborted) return
      const unreadable = new WalletError("connect.unreadable", toFailure(error).detail, {
        cause: error,
      })
      errors.report(unreadable, "contacts:connect-preview")
      dispatch({ type: "previewed", result: { kind: "error", code: toFailure(error).code } })
    }
  }

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      shown = signal
      // The stash is consume-once: a replayed start must not take it twice.
      if (taken) return
      taken = true
      const stash = deps.takeStash()
      if (stash) void preview(stash)
      else latest().navigate("/contacts", { replace: true })
    },

    async add() {
      const { sheet } = s()
      if (sheet.kind !== "confirm") return
      dispatch({ type: "adding" })
      const result = await deps.confirm(sheet.preview)
      if (result.kind === "added") {
        dispatch({ type: "added" })
        latest().navigate(`/contacts/${encodeURIComponent(result.navigateId)}`, { replace: true })
      } else if (result.kind === "conflict") {
        dispatch({ type: "conflict", existing: result.contact })
      } else {
        refused(result.code, "contacts:connect-confirm")
        dispatch({ type: "failed", code: result.code })
      }
    },
  }
}

export type ConnectReceiveFlow = ReturnType<typeof openConnectReceiveFlow>
