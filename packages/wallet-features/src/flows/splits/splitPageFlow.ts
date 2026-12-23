/**
 * The split page's screen flow: its link, a payment made another way confirmed, and the split
 * cancelled.
 */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { SplitFailure } from "./splitForm"
import { cancelSplit, confirmSharePaid, splitUrl, type SplitSession } from "./splits"

/** The sheet over the page: a share's payment to confirm, or the split to cancel. */
export type SplitPageSheet = { kind: "confirm"; share: number } | { kind: "cancel" }

/** What failed last: a confirm or the cancel, with its error's code. */
export interface SplitPageFailure extends SplitFailure {
  kind: "confirm" | "cancel"
}

export interface SplitPageState {
  /** The link every payer opens, once its key is read. */
  url?: string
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
    case "failed":
      return { ...s, busy: false, failed: e.failed }
  }
}

export interface SplitPageFlow {
  state: ReadonlyStore<SplitPageState>
  openConfirm(share: number): void
  openCancel(): void
  close(): void
  /** The open sheet's share was paid another way. */
  confirm(): Promise<void>
  cancel(): Promise<void>
  start(signal: AbortSignal): void
}

export function openSplitPageFlow(
  deps: { session: SplitSession; index: number },
  latest: () => { cancelled(): void },
): SplitPageFlow {
  const { session, index } = deps
  const state = memoryStore<SplitPageState>({ busy: false })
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
    start(signal) {
      void bestEffort("unknown", splitUrl(session, index)).then((url) => {
        if (url && !signal.aborted) dispatch({ type: "url", url })
      })
    },
  }
}
