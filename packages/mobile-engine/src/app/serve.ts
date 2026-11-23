import type { EngineState } from "../protocol"
import type { Engine } from "./engine"

/** `hear` gets every state, the current one first. */
export function watch(engine: Engine, hear: (state: EngineState) => void): () => void {
  const send = () => hear(engine.state.get())
  const stop = engine.state.subscribe(send)
  send()
  return stop
}
