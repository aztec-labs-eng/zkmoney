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
import copy from "../../contacts/ConnectReceiveScreen/ConnectReceiveScreen.copy"
import {
  confirmConnect,
  previewConnect,
  stashToPayload,
  type ConnectConfirmResult,
  type ConnectPreview,
  type ConnectPreviewResult,
} from "./connectReceive"
import {
  connectReceiveTransition,
  type ConnectReceiveEvent,
  type ConnectReceiveState,
} from "./connectReceiveTransition"
import { messagingClient } from "./inbox"
import { readTagForCommit } from "./registryResolution"

export interface ConnectReceiveDeps {
  takeStash(): ConnectStash | null
  preview(stash: ConnectStash): Promise<ConnectPreviewResult>
  confirm(preview: ConnectPreview): Promise<ConnectConfirmResult>
  platform: Pick<WalletPlatform, "errors">
}

export interface ConnectReceiveWeb {
  takeStash(): ConnectStash | null
}

export function connectReceiveFlowDeps(
  session: Pick<Session, "contacts" | "identity" | "xmtpClient"> & { page: Page },
  web: ConnectReceiveWeb,
): ConnectReceiveDeps {
  const own = () => session.identity.get().value
  return {
    takeStash: web.takeStash,
    preview: (stash) =>
      previewConnect(stashToPayload(stash), {
        decodeInline,
        verifyTag: (tag) => readTagForCommit(session.page, tag),
        ownTag: own()?.handle,
        ownL2Address: own()?.address,
      }),
    confirm: (preview) =>
      confirmConnect(preview, {
        mergeContact: (entry) => accountContacts(session).mergeContact(entry),
        sendConnectBack: session.xmtpClient
          ? async (peer, content) => (await messagingClient(session)).sendConnectBack(peer, content)
          : undefined,
        connectBackVersion: CONNECT_BACK_VERSION,
        ownTag: own()?.handle,
      }),
    platform: session.page.platform,
  }
}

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
  const refused = (code: ErrorCode, context: string, detail?: string, retry?: () => void) => {
    const error = new WalletError(code, detail)
    errors.report(error, context, {
      message: errors.message(error),
      ...(retry && { retry: { label: copy.tryAgain, run: retry } }),
    })
  }
  let shown: AbortSignal | undefined
  let taken = false

  const preview = async (stash: ConnectStash) => {
    try {
      const result = await deps.preview(stash)
      if (shown?.aborted) return
      if (result.kind === "error") {
        const again =
          result.code === "connect.unchecked"
            ? () => latest().navigate(`/connect${stash.hash}`)
            : undefined
        refused(result.code, "contacts:connect-preview", result.detail, again)
      }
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
