/**
 * A screen flow that loads one value when the screen shows, and again on `reload`. Its state is a Store the view
 * reads. A failure keeps its words, never an empty value.
 */
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import { cardErrorWords } from "../../card/cardView"

export type Loaded<T> =
  | { status: "loading" }
  | { status: "failed"; words: string }
  | { status: "ready"; value: T }

export interface LoadFlow<T> {
  state: ReadonlyStore<Loaded<T>>
  reload(): void
  /** The screen's start: the first load. */
  start(signal: AbortSignal): void
}

export function openLoadFlow<T>(load: () => Promise<T>): LoadFlow<T> {
  const state = memoryStore<Loaded<T>>({ status: "loading" })
  // Only the newest load may write: a reload that finishes after a later one is dropped.
  let round = 0
  let ended = false
  const run = () => {
    const mine = ++round
    // A reload keeps the value on screen while it reads again.
    if (state.get().status !== "ready") state.set({ status: "loading" })
    load().then(
      (value) => {
        if (!ended && mine === round) state.set({ status: "ready", value })
      },
      (error: unknown) => {
        if (!ended && mine === round) state.set({ status: "failed", words: cardErrorWords(error) })
      },
    )
  }
  return {
    state: state.readonly,
    reload: run,
    start(signal) {
      ended = false
      signal.addEventListener("abort", () => {
        ended = true
      })
      run()
    },
  }
}
