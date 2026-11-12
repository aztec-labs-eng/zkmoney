import { bootWallet } from "./app/boot"
import { readEngineConfig } from "./app/config"
import { createEngine } from "./app/engine"
import { serve } from "./app/serve"
import { nativeHost } from "./platform/host"

declare const __PAGE_BUILD__: string

const config = readEngineConfig(import.meta.env)
const engine = createEngine({
  build: __PAGE_BUILD__,
  network: config.network,
  threads: globalThis.crossOriginIsolated === true,
  boot: () => bootWallet(config),
})
const view = document.getElementById("state")
const post = nativeHost(window)
serve(engine, window, (state) => {
  // For a browser's inspector: in the app the page never shows.
  if (view) view.textContent = JSON.stringify(state, null, 2)
  post?.(state)
})
