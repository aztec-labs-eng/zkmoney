import type { ProvingStage } from "@obsidion/core/types"
import { serialTurns, type SendProgress, type SendTurns } from "@obsidion/sdk"
import { memoryStore, type ReadonlyStore } from "../store/store"

export interface OperationStage {
  stage: ProvingStage
  at: number
  txHash?: string
}

export interface ProvingProgress {
  stages: Readonly<Record<string, OperationStage>>
  waitingForLastSend: boolean
  signing: { started: number; ended: number; failed: boolean }
}

export interface SigningReport {
  start(): void
  end(failed?: boolean): void
}

export interface ProvingState {
  userFlows: number
  reserved: boolean
}

export interface Prover extends SendTurns {
  readonly state: ReadonlyStore<ProvingState>
  readonly progress: ReadonlyStore<ProvingProgress>
  readonly signing: SigningReport
  runUserFlow<T>(flow: () => Promise<T>): Promise<T>
  runBackground<T>(start: () => Promise<T>): Promise<T>
}

export const userFlowActive = (s: ProvingState): boolean => s.userFlows > 0

export const provingBusy = (s: ProvingState): boolean => userFlowActive(s) || s.reserved

export function createProver({ now }: { now: () => number }): Prover {
  const state = memoryStore<ProvingState>({ userFlows: 0, reserved: false })
  const sends = serialTurns()
  const progress = memoryStore<ProvingProgress>({
    stages: {},
    waitingForLastSend: false,
    signing: { started: 0, ended: 0, failed: false },
  })
  const heard: SendProgress = {
    stage(stage, operationId, txHash) {
      const current = progress.get()
      const entry = { stage, at: now(), ...(txHash ? { txHash } : {}) }
      progress.set({ ...current, stages: { ...current.stages, [operationId]: entry } })
    },
    lastSendWait: (waiting) => progress.set({ ...progress.get(), waitingForLastSend: waiting }),
  }
  const signing = (next: Partial<ProvingProgress["signing"]>) =>
    progress.set({ ...progress.get(), signing: { ...progress.get().signing, ...next } })
  const flows = (delta: number) =>
    state.set({ ...state.get(), userFlows: state.get().userFlows + delta })
  let backgroundProve: Promise<unknown> = Promise.resolve()
  let tail: Promise<void> | undefined
  const flowsIdle = () =>
    new Promise<void>((resolve) => {
      const off = state.subscribe(() => {
        if (userFlowActive(state.get())) return
        off()
        resolve()
      })
    })
  const release = (ended: Promise<void>) => {
    if (tail !== ended) return
    tail = undefined
    state.set({ ...state.get(), reserved: false })
  }
  return {
    state: state.readonly,
    progress: progress.readonly,
    turn: (send) =>
      sends.turn(() => {
        progress.set({ ...progress.get(), stages: {} })
        return send(heard)
      }),
    signing: {
      start: () => signing({ started: progress.get().signing.started + 1, failed: false }),
      end: (failed = false) => signing({ ended: progress.get().signing.ended + 1, failed }),
    },
    async runUserFlow(flow) {
      flows(1)
      try {
        await backgroundProve
        return await flow()
      } finally {
        flows(-1)
      }
    },
    runBackground(start) {
      const begin = () => {
        const started = start()
        backgroundProve = Promise.allSettled([started])
        return started
      }
      const run =
        !tail && !userFlowActive(state.get())
          ? begin()
          : (tail ?? Promise.resolve()).then(async () => {
              while (userFlowActive(state.get())) await flowsIdle()
              return begin()
            })
      const ended: Promise<void> = run.then(
        () => release(ended),
        () => release(ended),
      )
      tail = ended
      state.set({ ...state.get(), reserved: true })
      return run
    },
  }
}
