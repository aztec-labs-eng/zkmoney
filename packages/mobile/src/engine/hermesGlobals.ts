// Globals the engine's code reads that Hermes lacks.
import { createSubtle } from "./webCrypto"

// Oxide's libraries read Node's global Buffer.
globalThis.Buffer ??= require("buffer").Buffer
// Labs' L1 deploy code, which the engine never runs, adds an exit listener.
process.once ??= () => process
// ponytail: Latin digits only; amount input in other numbering systems needs Hermes Intl support.
Intl.supportedValuesOf ??= () => ["latn"]
// WebCrypto's subtle API, with SHA-256 on the foundation's native implementation.
const native = (
  globalThis as unknown as { __aztecReactNative: { sha256(data: Uint8Array): Uint8Array } }
).__aztecReactNative
if (!crypto.subtle) Object.assign(crypto, { subtle: createSubtle(native.sha256) })
// React Native's AbortSignal has neither static, which the engine's fetches use for their deadlines.
AbortSignal.timeout ??= (ms: number) => {
  const controller = new AbortController()
  setTimeout(
    () => controller.abort(Object.assign(new Error("signal timed out"), { name: "TimeoutError" })),
    ms,
  )
  return controller.signal
}
AbortSignal.any ??= (signals: AbortSignal[]) => {
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}
