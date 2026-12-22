import {
  bestEffort,
  memoryStore,
  type OperationRecord,
  type Operations,
  type Page,
  type Prover,
} from "@obsidion/front-core/headless"
import { currentOperation } from "../../operations/operations"

export type HandOffBeat = "preparing" | "signing" | "proving"

export type HandOffUntil = "handoff" | "sent" | "prepared"

export interface HandOffState {
  beat: HandOffBeat
  root?: string
}

export type HandOffChange =
  | { type: "operation"; root: OperationRecord | undefined; live: boolean }
  | { type: "signing"; started: boolean; ended: boolean; failed: boolean }

export function handOffStep(
  until: HandOffUntil,
  change: HandOffChange,
): "leave" | HandOffBeat | undefined {
  if (change.type === "signing") {
    if (change.started) return "signing"
    if (!change.ended || change.failed) return undefined
    return until === "handoff" ? "leave" : "proving"
  }
  const { root, live } = change
  if (!root) return undefined
  const chainHasIt = root.state === "sent" || root.state === "settled"
  if (until === "sent") {
    if (chainHasIt) return "leave"
    return root.provingStartedAt === undefined ? undefined : "proving"
  }
  if (!live && chainHasIt) return "leave"
  return until === "handoff" && root.provingStartedAt !== undefined ? "leave" : undefined
}

export interface HandOffInputs {
  session: {
    operations: Pick<Operations, "live" | "running" | "view" | "apply">
    page: Pick<Page, "now"> & { prover: Pick<Prover, "progress"> }
  }
  onLeave: () => void
  onBeat?: (beat: HandOffBeat) => void
  until: HandOffUntil
}

export type HandOffFlow = ReturnType<typeof openHandOffFlow>

export function openHandOffFlow(latest: () => HandOffInputs) {
  const state = memoryStore<HandOffState>({ beat: "preparing" })
  let left = false

  const rootOf = () => {
    const { operations } = latest().session
    if (state.get().root === undefined) {
      const root = currentOperation(operations.running.get(), operations.live.get())?.operationId
      if (root !== undefined) state.set({ ...state.get(), root })
    }
    return state.get().root
  }

  const leave = () => {
    if (left) return
    left = true
    const { operations, page } = latest().session
    const root = rootOf()
    if (root)
      void bestEffort("unknown", operations.apply(root, { type: "handedOff", at: page.now() }))
    latest().onLeave()
  }

  const step = (change: HandOffChange) => {
    const next = handOffStep(latest().until, change)
    if (next === "leave") return leave()
    if (!next || next === state.get().beat) return
    state.set({ ...state.get(), beat: next })
    latest().onBeat?.(next)
  }

  return {
    state: state.readonly,
    leave,
    start(signal: AbortSignal) {
      const { operations, page } = latest().session
      const check = () => {
        const root = rootOf()
        const record = operations.view.get().records.find((r) => r.operationId === root)
        step({
          type: "operation",
          root: record,
          live: root !== undefined && operations.live.get().has(root),
        })
      }
      check()
      const { progress } = page.prover
      let last = progress.get().signing
      const offs = [
        operations.live.subscribe(check),
        operations.view.subscribe(check),
        progress.subscribe(() => {
          const { signing } = progress.get()
          const started = signing.started !== last.started
          const ended = signing.ended !== last.ended
          last = signing
          step({ type: "signing", started, ended, failed: signing.failed })
        }),
      ]
      signal.addEventListener("abort", () => offs.forEach((off) => off()), { once: true })
    },
  }
}
