import { createPace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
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
import { nativePxeHost } from "./platform/nativePxe"
import { removePageData } from "./platform/pageStores"
import { pagePrefs } from "./platform/prefs"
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
  // The app's aztec-rs PXE runs in place of the page's, and proves itself.
  const proved = () => payment.hear({ kind: "proved" })
  const pxe = nativePxeHost(window, __AZTEC_MAJOR__, proved, config.nativePxeDevUrl)
  const prove = pxe ? undefined : nativeProve(window, __AZTEC_MAJOR__, proved)
  const storeKey = nativeStoreKey(window)
  const engine = createEngine({
    build: __PAGE_BUILD__,
    network: config.network,
    threads: globalThis.crossOriginIsolated === true,
    prover: prove || pxe ? "native" : "wasm",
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
        { prove, storeKey, pxe },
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
