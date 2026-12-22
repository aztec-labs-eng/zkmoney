import { Barretenberg, BarretenbergSync } from "@aztec-foundation/bb.js"
import type { BackendOptions } from "@aztec-foundation/bb.js"
import { createLogger } from "@aztec-labs/foundation/log"
import { bestEffort } from "@obsidion/core/errors"
import { iosBehindMacUserAgent } from "@obsidion/passkey-web/device"

declare const __BB_WASM_PATH__: string | undefined

const IOS_SETTINGS = { memory: { maximum: 2 ** 14 }, srsSize: 2 ** 18 }

export type IosSettings = Pick<BackendOptions, "memory" | "srsSize">

export const iosSettings = (): IosSettings =>
  iosBehindMacUserAgent({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
  })
    ? IOS_SETTINGS
    : {}

export function barretenbergWasm(
  ios = iosSettings(),
): Pick<BackendOptions, "wasmPath" | "memory" | "srsSize"> {
  const wasmPath = typeof __BB_WASM_PATH__ === "string" ? __BB_WASM_PATH__ : undefined
  const shared = typeof SharedArrayBuffer !== "undefined" && globalThis.crossOriginIsolated === true
  return {
    ...(wasmPath && shared ? { wasmPath } : {}),
    ...ios,
  }
}

export function proverBackend(ios?: IosSettings): Promise<Barretenberg> {
  return Barretenberg.initSingleton({
    logger: createLogger("pxe:prover").verbose,
    ...barretenbergWasm(ios),
  })
}

export function syncBackend(ios?: IosSettings): Promise<BarretenbergSync> {
  return BarretenbergSync.initSingleton(barretenbergWasm(ios))
}

export async function warmSyncBackend(): Promise<void> {
  const start = async () => syncBackend()
  await bestEffort("unknown", start())
}
