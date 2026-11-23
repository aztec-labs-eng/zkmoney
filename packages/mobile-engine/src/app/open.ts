import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, openDatabase, queries } from "@obsidion/front-core/headless"
import { nativeHold, nativeSign, nativeStoreKey, type AppChannel } from "../platform/host"
import { removePageData } from "../platform/pageStores"
import { nativeCeremony } from "../platform/passkeyCeremony"
import { pagePrefs } from "../platform/prefs"
import { bootWallet } from "./boot"
import { readEngineConfig, type Env } from "./config"
import { createEngine } from "./engine"
import { createLifecycle } from "./lifecycle"
import { createPasskey } from "./passkeyCreation"
import { createPaymentStage } from "./paymentStage"

/** The app the engine runs in. */
export interface EngineHost {
  app: AppChannel
  env: Env
  build: string
  rpId: string
  userAgent: string
  /** Where the phone's settings rest. */
  prefs: Storage
  /** Starts a fresh engine, as after a sign-out. */
  reload(): void
}

export function openEngine(host: EngineHost) {
  const config = readEngineConfig(host.env)
  const pace = createPace()
  // The app says when it leaves the foreground: iOS suspends the engine with it.
  const lifecycle = createLifecycle(pace, nativeHold(host.app))
  const { visible } = lifecycle
  const now = Date.now
  // In memory: the runtime's backoffs. What the web wallet keeps on disk opens with the PXE's data.
  const db = openDatabase(memoryBackend())
  const query = queries({ pace, visible, now })
  // The account's signer ends one of a payment's steps.
  const payment = createPaymentStage(now)
  const storeKey = nativeStoreKey(host.app)
  return createEngine({
    build: host.build,
    network: config.network,
    boot: () =>
      bootWallet(config, { query, now, sign: nativeSign(host.app), payment }, { storeKey }),
    query,
    lifecycle,
    runtime: { db, visible, pace, now, sinceLoad: () => performance.now() },
    removeData: () => removePageData(storeKey),
    reload: host.reload,
    ceremony: nativeCeremony(host.app),
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: host.rpId, name, userAgent: host.userAgent }),
    prefs: pagePrefs(host.prefs),
    payment,
  })
}
