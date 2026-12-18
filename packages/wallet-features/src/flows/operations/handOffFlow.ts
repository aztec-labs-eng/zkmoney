/**
 * A flow's working phase: the working beat until the user's part is over, then it leaves at once
 * and the bell carries the operation. The user's part ends when the passkey ceremony does, when the
 * flow's operation starts proving (a flow with no ceremony), or when the operation leaves this
 * page. A flow that fails, or a ceremony that fails, stays so its screen can say why.
 */
import {
  bestEffort,
  memoryStore,
  type OperationRecord,
  type Operations,
  type Page,
  type Prover,
} from "@obsidion/front-core/headless"
import { currentOperation } from "../../operations/operations"

/** `signing` while a passkey prompt is up; `proving` once the flow's ceremonies are over. */
export type HandOffBeat = "preparing" | "signing" | "proving"

/**
 * When the hand-off leaves. `handoff` leaves once the user's part is over. `sent` holds the beat
 * through the proof, for a flow whose next screen would compete with it: it leaves once the
 * operation is sent. `prepared` holds it through every ceremony and proof the flow asks for, until
 * the flow's screen says it is prepared or the operation leaves the page.
 */
export type HandOffUntil = "handoff" | "sent" | "prepared"

export interface HandOffState {
  beat: HandOffBeat
  /** The flow's operation: the root one running at the start, or the first to start after. */
  root?: string
}

/** What moved: the flow's operation, or the page's passkey prompts. */
export type HandOffChange =
  | { type: "operation"; root: OperationRecord | undefined; live: boolean }
  | { type: "signing"; started: boolean; ended: boolean; failed: boolean }

/** What the hand-off does after a change: leave, move to a beat, or nothing. */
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
  // Settled, or `sent` and released: nothing is left for this page to show.
  if (!live && chainHasIt) return "leave"
  return until === "handoff" && root.provingStartedAt !== undefined ? "leave" : undefined
}

export interface HandOffInputs {
  session: {
    operations: Pick<Operations, "live" | "running" | "view" | "apply">
    page: Pick<Page, "now"> & { prover: Pick<Prover, "progress"> }
  }
  /** Leave the flow's surface. Called at most once. */
  onLeave: () => void
  /** Each beat the hand-off moves to, for a flow that draws its status elsewhere. */
  onBeat?: (beat: HandOffBeat) => void
  until: HandOffUntil
}

export type HandOffFlow = ReturnType<typeof openHandOffFlow>

export function openHandOffFlow(latest: () => HandOffInputs) {
  const state = memoryStore<HandOffState>({ beat: "preparing" })
  let left = false

  /** The flow's operation, fixed once one runs. A leave before the start asks for it too. */
  const rootOf = () => {
    const { operations } = latest().session
    if (state.get().root === undefined) {
      const root = currentOperation(operations.running.get(), operations.live.get())?.operationId
      if (root !== undefined) state.set({ ...state.get(), root })
    }
    return state.get().root
  }

  /** Leave now: the bell carries the operation, which runs on. */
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
      // A prompt already up when the flow opens.
      if (last.started > last.ended)
        step({ type: "signing", started: true, ended: false, failed: false })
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
