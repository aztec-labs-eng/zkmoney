import { beforeEach, vi } from "vitest"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { sandboxConfig, TEST_CONFIG } from "./support/seedBootConfig"
import { testWalletDbs } from "./support/fakeWalletDb"
;(globalThis as { [key: symbol]: unknown })[TEST_CONFIG] = await sandboxConfig()
vi.resetModules()
const { __setWalletDbBackendForTests, closeWalletStore, openWalletStore } = await import(
  "../src/platform/storage/walletStorage"
)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const walletDbs = testWalletDbs()
const TEST_PAGE = Symbol.for("zk.money/test-page")
__setWalletDbBackendForTests(walletDbs)
beforeEach(async () => {
  await closeWalletStore()
  walletDbs.reset()
  await openWalletStore(sandboxProfile().shared.rollupVersion, { persistent: false })
  const page = (globalThis as { [TEST_PAGE]?: { device: { load(): Promise<void> } } })[TEST_PAGE]
  await page?.device.load()
})

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])
const realFetch = globalThis.fetch
const isLoopback = (url: string) => {
  try {
    return LOOPBACK.has(new URL(url).hostname)
  } catch {
    return true
  }
}
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (!isLoopback(url)) {
    return Promise.reject(new Error(`web-wallet tests must not reach the network: ${url}`))
  }
  return realFetch(input, init)
}) as typeof fetch

if (typeof window !== "undefined") {
  ;(window as { PublicKeyCredential?: unknown }).PublicKeyCredential ??= class {}
  const nav = navigator as Navigator & { locks?: unknown }
  if (!nav.locks) {
    const queues = new Map<string, Promise<unknown>>()
    Object.defineProperty(nav, "locks", {
      configurable: true,
      value: {
        request: (name: string, fn: () => Promise<unknown>) => {
          const previous = queues.get(name) ?? Promise.resolve()
          const run = previous.then(fn, fn)
          queues.set(
            name,
            run.catch(() => {}),
          )
          return run
        },
      },
    })
  }
}

if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.show ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
}
