import { bestEffort, WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { SplitFailure } from "./splitForm"
import {
  cancelSplit,
  confirmSharePaid,
  sendShareAgain,
  splitUrl,
  type SplitSession,
} from "./splits"

export type SplitPageSheet = { kind: "confirm"; share: number } | { kind: "cancel" }

export interface SplitPageFailure extends SplitFailure {
  kind: "confirm" | "cancel" | "resend"
}

export interface SplitPageState {
  url?: string
  unsent: readonly number[]
  sheet?: SplitPageSheet
  busy: boolean
  failed?: SplitPageFailure
}

export type SplitPageEvent =
  | { type: "url"; url: string }
  | { type: "open"; sheet: SplitPageSheet }
  | { type: "close" }
  | { type: "busy" }
  | { type: "done" }
  | { type: "sent"; share: number }
  | { type: "failed"; failed: SplitPageFailure }

export function splitPageTransition(s: SplitPageState, e: SplitPageEvent): SplitPageState {
  switch (e.type) {
    case "url":
      return { ...s, url: e.url }
    case "open":
      return s.busy ? s : { ...s, sheet: e.sheet, failed: undefined }
    case "close":
      return s.busy ? s : { ...s, sheet: undefined, failed: undefined }
    case "busy":
      return { ...s, busy: true, failed: undefined }
    case "done":
      return { ...s, busy: false, sheet: undefined }
    case "sent":
      return { ...s, busy: false, unsent: s.unsent.filter((share) => share !== e.share) }
    case "failed":
      return { ...s, busy: false, failed: e.failed }
  }
}

export interface SplitPageFlow {
  state: ReadonlyStore<SplitPageState>
  openConfirm(share: number): void
  openCancel(): void
  close(): void
  confirm(): Promise<void>
  cancel(): Promise<void>
  resend(share: number): Promise<void>
  start(signal: AbortSignal): void
}

export function openSplitPageFlow(
  deps: { session: SplitSession; index: number; unsent: readonly number[] },
  latest: () => { cancelled(): void },
): SplitPageFlow {
  const { session, index } = deps
  const state = memoryStore<SplitPageState>({ unsent: deps.unsent, busy: false })
  const dispatch = (event: SplitPageEvent) => state.set(splitPageTransition(state.get(), event))
  const run = async (kind: SplitPageFailure["kind"], work: () => Promise<void>) => {
    if (state.get().busy) return
    dispatch({ type: "busy" })
    try {
      await work()
    } catch (e) {
      dispatch({
        type: "failed",
        failed: { kind, ...(e instanceof WalletError && { code: e.code, data: e.data }) },
      })
    }
  }
  return {
    state: state.readonly,
    openConfirm: (share) => dispatch({ type: "open", sheet: { kind: "confirm", share } }),
    openCancel: () => dispatch({ type: "open", sheet: { kind: "cancel" } }),
    close: () => dispatch({ type: "close" }),
    confirm() {
      const { sheet } = state.get()
      if (sheet?.kind !== "confirm") return Promise.resolve()
      return run("confirm", async () => {
        await confirmSharePaid(session, index, sheet.share)
        dispatch({ type: "done" })
      })
    },
    cancel: () =>
      run("cancel", async () => {
        await cancelSplit(session, index)
        dispatch({ type: "done" })
        latest().cancelled()
      }),
    resend: (share) =>
      run("resend", async () => {
        if (await sendShareAgain(session, index, share)) dispatch({ type: "sent", share })
        else dispatch({ type: "failed", failed: { kind: "resend" } })
      }),
    start(signal) {
      void bestEffort("unknown", splitUrl(session, index)).then((url) => {
        if (url && !signal.aborted) dispatch({ type: "url", url })
      })
    },
  }
}
