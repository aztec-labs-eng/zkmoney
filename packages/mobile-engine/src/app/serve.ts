import type { EngineState } from "../protocol"
import type { Engine } from "./engine"

/** The page's entry on `window`, which the app calls. */
export type PageEntry = Pick<Engine, "request" | "lifecycle">

declare global {
  interface Window {
    zkmEngine?: PageEntry
  }
}

/**
 * Puts the engine on the bridge: the app calls `zkmEngine.request` and `zkmEngine.lifecycle`, and
 * `hear` gets every state, the current one first.
 */
export function serve(
  engine: Engine,
  scope: { zkmEngine?: PageEntry },
  hear: (state: EngineState) => void,
): () => void {
  scope.zkmEngine = { request: engine.request, lifecycle: engine.lifecycle }
  const send = () => hear(engine.state.get())
  const stop = engine.state.subscribe(send)
  send()
  return stop
}
