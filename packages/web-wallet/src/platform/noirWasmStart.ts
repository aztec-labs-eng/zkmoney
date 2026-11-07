import { ON_START, readyValue, resource } from "@obsidion/front-core"
import { initNoirWasm, type NoirWasm } from "./noirProver"

/** The page's witness wasm start: made on a proof's first wait, and again once it failed. */
export function pageNoirWasm(): NoirWasm {
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const start = resource("noirWasm", ON_START, () => initNoirWasm().then(() => true as const))
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  return () => readyValue(start).then(() => undefined)
}
