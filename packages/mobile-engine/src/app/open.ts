import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, openDatabase, queries } from "@obsidion/front-core/headless"
import { nativeHold, nativeSign, nativeStoreKey, type WebKitScope } from "../platform/host"
import { nativeProve } from "../platform/nativeProver"
import { removePageData } from "../platform/pageStores"
import { nativeCeremony } from "../platform/passkeyCeremony"
import { pagePrefs } from "../platform/prefs"
import { bootWallet } from "./boot"
import { readEngineConfig, type Env } from "./config"
import { createEngine } from "./engine"
import { createLifecycle } from "./lifecycle"
import { createPasskey } from "./passkeyCreation"
import { createPaymentStage } from "./paymentStage"

/** Where the engine runs: a web view's page, or the app's own JavaScript. */
export interface EngineHost {
  scope: WebKitScope
  env: Env
  build: string
  aztecMajor: string
  rpId: string
  userAgent: string
  /** Where the phone's settings rest, when not in the page's local storage. */
  prefs?: Storage
  /** Starts a fresh engine, as after a sign-out. */
  reload(): void
}

export function openEngine(host: EngineHost) {
  const config = readEngineConfig(host.env)
  const pace = createPace()
  // The app says when it leaves the foreground: iOS suspends the engine with it.
  const lifecycle = createLifecycle(pace, nativeHold(host.scope))
  const { visible } = lifecycle
  const now = Date.now
  // In memory: the runtime's backoffs. What the web wallet keeps on disk opens with the PXE's data.
  const db = openDatabase(memoryBackend())
  const query = queries({ pace, visible, now })
  // The account's signer and the app's prover each end one of a payment's steps.
  const payment = createPaymentStage(now)
  const prove = nativeProve(host.scope, host.aztecMajor, () => payment.hear({ kind: "proved" }))
  const storeKey = nativeStoreKey(host.scope)
  return createEngine({
    build: host.build,
    network: config.network,
    threads: globalThis.crossOriginIsolated === true,
    prover: prove ? "native" : "wasm",
    boot: () =>
      bootWallet(config, { query, now, sign: nativeSign(host.scope), payment }, { prove, storeKey }),
    query,
    lifecycle,
    runtime: { db, visible, pace, now, sinceLoad: () => performance.now() },
    removeData: () => removePageData(storeKey),
    reload: host.reload,
    ceremony: nativeCeremony(host.scope),
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: host.rpId, name, userAgent: host.userAgent }),
    prefs: pagePrefs(host.prefs),
    payment,
  })
}
