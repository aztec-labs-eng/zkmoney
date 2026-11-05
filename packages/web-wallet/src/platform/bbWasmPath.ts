import type { BackendOptions } from "@aztec-foundation/bb.js"

/** Baked by `bbWasmAsset.ts`; undefined outside a build. */
declare const __BB_WASM_PATH__: string | undefined

// bb.js gives these iPhone settings only to an iPhone or iPad user agent, and iPadOS and a
// desktop-mode iPhone send a Mac one. Remove them when the bb.js pin includes ZKM-1779 and
// ZKM-1782.
const IOS_SETTINGS = { memory: { maximum: 2 ** 14 }, srsSize: 2 ** 18 }

const iosWithMacUserAgent = () =>
  /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1

/**
 * bb.js options that load its threads wasm from the build's own asset. Only where bb.js picks the
 * threads build, which needs shared memory; elsewhere it loads the wasm it carries. Kept apart from
 * bb.js, so passing the path on does not load it.
 */
export function barretenbergWasm(): Pick<BackendOptions, "wasmPath" | "memory" | "srsSize"> {
  const wasmPath = typeof __BB_WASM_PATH__ === "string" ? __BB_WASM_PATH__ : undefined
  const shared = typeof SharedArrayBuffer !== "undefined" && globalThis.crossOriginIsolated === true
  return {
    ...(wasmPath && shared ? { wasmPath } : {}),
    ...(iosWithMacUserAgent() ? IOS_SETTINGS : {}),
  }
}
