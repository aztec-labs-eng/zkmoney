import { createPace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import { bootWallet } from "./app/boot"
import { multiPasskeyOf, readEngineConfig } from "./app/config"
import { createEngine } from "./app/engine"
import { createLifecycle } from "./app/lifecycle"
import { createPaymentStage } from "./app/paymentStage"
import { createBackupPasskey, createPasskey } from "./app/passkeyCreation"
import { serve } from "./app/serve"
import {
  nativeHold,
  nativeHost,
  nativeKeeper,
  nativePhoneKey,
  nativeRelease,
  nativeSign,
  nativeStoreKey,
  nativeStores,
} from "./platform/host"
import { nativeCeremony } from "./platform/passkeyCeremony"
import { nativeProve } from "./platform/nativeProver"
import { removePageData } from "./platform/pageStores"
import { pagePrefs } from "./platform/prefs"
import { pageUsage } from "./platform/usage"

declare const __PAGE_BUILD__: string
declare const __AZTEC_MAJOR__: string
declare const __PASSKEY_RP_ID__: string

// A function, so the page's stores are built here and are not module state.
async function openPage() {
  const config = readEngineConfig(import.meta.env)
  // Test only: whether bb.js gets its threads in this web view.
  console.log(`[boot] cross-origin isolated: ${globalThis.crossOriginIsolated === true}`)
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
  // A page without the multi-passkey flow reads, makes and signs with no phone key, and creates no
  // backup passkey.
  const multiPasskey = multiPasskeyOf(import.meta.env)
  const phoneKey = multiPasskey ? nativePhoneKey(window) : undefined
  // The app hands back the account the last page reloaded onto, once. Only a key's add reloads onto
  // one.
  const keeper = nativeKeeper(window)
  const handed = multiPasskey && keeper ? await bestEffort("unknown", keeper.handed()) : undefined
  const engine = createEngine({
    build: __PAGE_BUILD__,
    network: config.network,
    threads: globalThis.crossOriginIsolated === true,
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
          phoneKey,
          payment,
          usage,
          origin,
        },
        { prove, storeKey },
      ),
    lifecycle,
    now,
    removeData: () => removePageData(storeKey),
    keeper,
    handed,
    reload: () => setTimeout(() => location.reload()),
    postStores: nativeStores(window),
    ceremony: nativeCeremony(window),
    multiPasskey,
    phoneKey,
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: __PASSKEY_RP_ID__, name, userAgent: navigator.userAgent }),
    backupCeremony: (backup) => (multiPasskey ? nativeCeremony(window, backup) : undefined),
    createBackupPasskey: (ceremony, request) =>
      createBackupPasskey(ceremony, {
        rpId: __PASSKEY_RP_ID__,
        userAgent: navigator.userAgent,
        ...request,
      }),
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
