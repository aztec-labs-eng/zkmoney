import { openEngine } from "./app/open"
import { serve } from "./app/serve"
import { nativeHost, webViewChannel } from "./platform/host"

declare const __PAGE_BUILD__: string
declare const __AZTEC_MAJOR__: string
declare const __PASSKEY_RP_ID__: string

const app = webViewChannel(window)
const engine = openEngine({
  app,
  prover: window.webkit?.messageHandlers?.[`zkmProverV${__AZTEC_MAJOR__}`],
  env: import.meta.env,
  build: __PAGE_BUILD__,
  rpId: __PASSKEY_RP_ID__,
  userAgent: navigator.userAgent,
  reload: () => setTimeout(() => location.reload()),
})
const view = document.getElementById("state")
const post = nativeHost(app)
serve(engine, window, (state) => {
  // For a browser's inspector: in the app the page never shows.
  if (view) view.textContent = JSON.stringify(state, null, 2)
  post?.(state)
})
