import { createPace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import {
  nativeHold,
  nativeKeeper,
  nativeRelease,
  nativeSign,
  nativeStoreKey,
  nativeStores,
  type AppChannel,
} from "../platform/host"
import { removePageData } from "../platform/pageStores"
import { nativeCeremony } from "../platform/passkeyCeremony"
import { pagePrefs } from "../platform/prefs"
import { pageUsage } from "../platform/usage"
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
  /** The origin of the engine's own scripts, whose frames an error report keeps. */
  origin: string
  /** Where the phone's settings and the usage data's device id rest. */
  prefs: Storage
  /** Starts a fresh engine, as after a sign-out. */
  reload(): void
}

export async function openEngine(host: EngineHost) {
  const config = readEngineConfig(host.env)
  // What the app is, which every event and report names. An app that does not answer sends nothing.
  const release = await bestEffort("unknown", nativeRelease(host.app)())
  const usage = pageUsage(config.usageUrl, release, host.prefs)
  const pace = createPace()
  // The app says when it leaves the foreground: iOS suspends the engine with it.
  const lifecycle = createLifecycle(pace, nativeHold(host.app))
  const { visible } = lifecycle
  const now = Date.now
  // The account's signer ends one of a payment's steps.
  const payment = createPaymentStage(now)
  const storeKey = nativeStoreKey(host.app)
  return createEngine({
    build: host.build,
    network: config.network,
    boot: () =>
      bootWallet(
        config,
        {
          now,
          pace,
          visible,
          rpId: host.rpId,
          sign: nativeSign(host.app),
          payment,
          usage,
          origin: host.origin,
        },
        { storeKey },
      ),
    lifecycle,
    now,
    removeData: () => removePageData(storeKey),
    keeper: nativeKeeper(host.app),
    reload: host.reload,
    postStores: nativeStores(host.app),
    ceremony: nativeCeremony(host.app),
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: host.rpId, name, userAgent: host.userAgent }),
    prefs: pagePrefs(host.prefs),
    payment,
    usage,
    origin: host.origin,
  })
}
