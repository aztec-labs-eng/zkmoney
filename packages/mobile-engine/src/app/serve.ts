import type { EngineState } from "../protocol"
import type { Engine } from "./engine"

/** The page's entry on `window`, which the app calls. */
export type PageEntry = Pick<Engine, "request" | "lifecycle">

declare global {
  interface Window {
    zkmEngine?: PageEntry
  }
}

/** `hear` gets every state, the current one first. */
export function watch(engine: Engine, hear: (state: EngineState) => void): () => void {
  const send = () => hear(engine.state.get())
  const stop = engine.state.subscribe(send)
  send()
  return stop
}

/** Puts the engine on a web view's bridge: the app calls `zkmEngine.request` and `.lifecycle`. */
export function serve(
  engine: Engine,
  scope: { zkmEngine?: PageEntry },
  hear: (state: EngineState) => void,
): () => void {
  scope.zkmEngine = { request: engine.request, lifecycle: engine.lifecycle }
  return watch(engine, hear)
}
