// Globals the engine's code reads at load that Hermes lacks.
// Oxide's libraries read Node's global Buffer.
globalThis.Buffer ??= require("buffer").Buffer
// Labs' L1 deploy code, which the engine never runs, adds an exit listener.
process.once ??= () => process
// ponytail: Latin digits only; amount input in other numbering systems needs Hermes Intl support.
Intl.supportedValuesOf ??= () => ["latn"]
// WebCrypto's SHA-256 digest, the one subtle call the engine's code makes, on the foundation's native SHA-256.
const native = (globalThis as unknown as { __aztecReactNative: { sha256(data: Uint8Array): Uint8Array } })
  .__aztecReactNative
if (!crypto.subtle) {
  const digest = async (algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> => {
    const name = typeof algorithm === "string" ? algorithm : algorithm.name
    if (name.toUpperCase() !== "SHA-256") throw new Error(`crypto.subtle.digest: ${name} is unsupported`)
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data)
    return native.sha256(bytes).slice().buffer
  }
  Object.assign(crypto, { subtle: { digest } })
}
// React Native's AbortSignal has neither static, which the engine's fetches use for their deadlines.
AbortSignal.timeout ??= (ms: number) => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(Object.assign(new Error("signal timed out"), { name: "TimeoutError" })), ms)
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
