import { createPace } from "@obsidion/core/cadence"
import {
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
} from "@obsidion/front-core"
import { bootWallet } from "./app/boot"
import { readAsks, readEngineConfig } from "./app/config"
import { createEngine } from "./app/engine"
import { createPasskey } from "./app/passkeyCreation"
import { serve } from "./app/serve"
import { nativeHost, nativeSign } from "./platform/host"
import { nativeCeremony } from "./platform/passkeyCeremony"
import { nativeProve } from "./platform/nativeProver"
import { removePageData } from "./platform/pxeStore"

declare const __PAGE_BUILD__: string
declare const __AZTEC_MAJOR__: string
declare const __PASSKEY_RP_ID__: string

// A function, so the page's stores are built here and are not module state.
function openPage() {
  const config = readEngineConfig(import.meta.env)
  const pace = createPace()
  // The web view sits in the app's window, and iOS suspends it with the app.
  const visible = memoryStore(true)
  const now = Date.now
  const sinceLoad = () => performance.now()
  // In memory: the runtime's backoffs. What the web wallet keeps on disk opens with the PXE's data.
  const db = openDatabase(memoryBackend())
  const query = queries({ pace, visible, now })
  // The wallet's sends take their turns on it, and each payment runs as its user flow.
  const prover = createProver({ now })
  const prove = nativeProve(window, __AZTEC_MAJOR__)
  const asks = readAsks(import.meta.env)
  const engine = createEngine({
    build: __PAGE_BUILD__,
    network: config.network,
    threads: globalThis.crossOriginIsolated === true,
    prover: prove ? "native" : "wasm",
    asks,
    boot: () =>
      bootWallet(
        config,
        { query, now, visible, sinceLoad, prover, asks, pace, sign: nativeSign(window) },
        prove,
      ),
    gate: prover,
    query,
    runtime: { db, visible, pace, now, sinceLoad },
    removeData: removePageData,
    reload: () => setTimeout(() => location.reload()),
    ceremony: nativeCeremony(window),
    createPasskey: (ceremony, name) =>
      createPasskey(ceremony, { rpId: __PASSKEY_RP_ID__, name, userAgent: navigator.userAgent }),
  })
  const view = document.getElementById("state")
  const post = nativeHost(window)
  serve(engine, window, (state) => {
    // For a browser's inspector: in the app the page never shows.
    if (view) view.textContent = JSON.stringify(state, null, 2)
    post?.(state)
  })
}

openPage()
