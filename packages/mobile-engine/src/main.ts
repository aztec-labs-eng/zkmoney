import { createPace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import { memoryStore } from "@obsidion/front-core/headless"
import { bootWallet } from "./app/boot"
import { readEngineConfig } from "./app/config"
import { createEngine } from "./app/engine"
import { createLifecycle } from "./app/lifecycle"
import { createPaymentStage } from "./app/paymentStage"
import { createPasskey } from "./app/passkeyCreation"
import { serve } from "./app/serve"
import {
  nativeHold,
  nativeHost,
  nativeKeeper,
  nativeRelease,
  nativeSign,
  nativeStoreKey,
  nativeStores,
} from "./platform/host"
import { nativeCeremony } from "./platform/passkeyCeremony"
import { nativeProve } from "./platform/nativeProver"
import { removePageData } from "./platform/pageStores"
import { pagePrefs } from "./platform/prefs"
import { threadsLoad } from "./platform/threads"
import { pageUsage } from "./platform/usage"

declare const __PAGE_BUILD__: string
declare const __AZTEC_MAJOR__: string
declare const __PASSKEY_RP_ID__: string

// A function, so the page's stores are built here and are not module state.
async function openPage() {
  const config = readEngineConfig(import.meta.env)
  // What the app is, which every event and report names. The app answers at once; a page it does
  // not answer sends nothing.
  const release = nativeRelease(window)
  const usage = pageUsage(config.usageUrl, release && (await bestEffort("unknown", release())))
  const origin = location.origin
  const pace = createPace()
  // The app says when it leaves the foreground: iOS suspends the web view with it.
  const lifecycle = createLifecycle(pace, nativeHold(window))
  const { visible } = lifecycle
  const now = Date.now
  // The account's signer and the app's prover each end one of a payment's steps.
  const payment = createPaymentStage(now)
  const prove = nativeProve(window, __AZTEC_MAJOR__, () => payment.hear({ kind: "proved" }))
  const storeKey = nativeStoreKey(window)
  // Started at once, so its two workers load while the boot reads the network.
  const threads = memoryStore(false)
  const threadsLoaded = threadsLoad().then((loaded) => {
    threads.set(loaded)
    return loaded
  })
  const engine = createEngine({
    build: __PAGE_BUILD__,
    network: config.network,
    threads: threads.readonly,
    prover: prove ? "native" : "wasm",
    boot: () =>
      bootWallet(
        config,
        {
          now,
          pace,
          visible,
          rpId: __PASSKEY_RP_ID__,
          sign: nativeSign(window),
          payment,
          usage,
          origin,
        },
        { prove, storeKey, threads: threadsLoaded },
      ),
    lifecycle,
    now,
    removeData: () => removePageData(storeKey),
    keeper: nativeKeeper(window),
    reload: () => setTimeout(() => location.reload()),
    postStores: nativeStores(window),
    ceremony: nativeCeremony(window),
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: __PASSKEY_RP_ID__, name, userAgent: navigator.userAgent }),
    prefs: pagePrefs(),
    payment,
    usage,
    origin,
  })
  const view = document.getElementById("state")
  const post = nativeHost(window)
  serve(engine, window, (state) => {
    // For a browser's inspector: in the app the page never shows.
    if (view) view.textContent = JSON.stringify(state, null, 2)
    post?.(state)
  })
}

void openPage()
