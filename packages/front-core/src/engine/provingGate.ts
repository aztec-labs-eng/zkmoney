/**
 * Priority gate between user-initiated transactions and background proving (the SIPA pool
 * refill, a deposit address's broadcast, an upgrade's automatic step). Local proving is hard
 * single-flight (a second `sendTx` while one proves throws `LocalProvingInFlight`) and the PXE job
 * queue is FIFO with no priority, so a background proof in the wrong place makes a user's tx FAIL,
 * not just run slow. Mid-proof abort is not possible in the browser (the abort signal is only read
 * at phase boundaries, and bb.js has no cancellation API), so priority means three things:
 * background proofs run one at a time, none starts while a user flow is active, and a user flow
 * waits out a background proof already past the point of no return instead of colliding with it.
 *
 * Correctness leans on JS single-threading: `runUserFlow` raises its count synchronously before
 * its first await, and a background proof starts in the same synchronous block that checks
 * `userFlowActive` — no interleaving can slip between the two.
 */
import { memoryStore, type ReadonlyStore } from "./store"

export interface ProvingState {
  /** User-initiated tx flows running. */
  userFlows: number
  /** A background proof is reserved. */
  reserved: boolean
}

export interface ProvingGate {
  readonly state: ReadonlyStore<ProvingState>
  /** Run a user-initiated tx flow: raise the count, wait out any in-flight background proof. */
  runUserFlow<T>(flow: () => Promise<T>): Promise<T>
  /**
   * Reserve the prover for a background proof. With none reserved and no user flow running it
   * starts now; otherwise once every one reserved before it has ended and no user flow runs. User
   * flows raised after it starts wait it out. The failure still belongs to the caller — a failed
   * background proof must never fail a user flow. Never call it from inside a reserved proof or a
   * user flow: it would wait on itself.
   */
  runBackground<T>(start: () => Promise<T>): Promise<T>
}

/** Background provers must not start while this holds. */
export const userFlowActive = (s: ProvingState): boolean => s.userFlows > 0

/** A user flow runs or a background proof is reserved: a caller that must not wait defers. */
export const provingBusy = (s: ProvingState): boolean => userFlowActive(s) || s.reserved

/** The page's one gate: every session of the page proves through the same prover. */
export function createProvingGate(): ProvingGate {
  const state = memoryStore<ProvingState>({ userFlows: 0, reserved: false })
  const flows = (delta: number) =>
    state.set({ ...state.get(), userFlows: state.get().userFlows + delta })
  /** The background proof that started last. */
  let backgroundProve: Promise<unknown> = Promise.resolve()
  /** Settles once every background proof reserved so far has ended; unset while none is. */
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
