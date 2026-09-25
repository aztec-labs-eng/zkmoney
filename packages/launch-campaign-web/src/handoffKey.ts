/**
 * `handoff-key.html`, framed by the wallet tab a hand-off opened: reads this host's key cookie
 * (`registration/walletHandoff.ts`), clears it, and posts it to the wallet origin, the only target
 * it names. A frame with no key posts `key: null`, so the wallet stops waiting.
 */
import {
  HANDOFF_KEY_TYPE,
  handoffCookie,
  readHandoffCookie,
  type HandoffKeyMessage,
} from "@obsidion/passkey-web"
import { walletOrigin } from "./registration/walletOrigin"

const secure = location.protocol === "https:"
const key = readHandoffCookie(document.cookie, secure)
if (key) document.cookie = handoffCookie("", secure, 0)
if (window.parent !== window) {
  const message: HandoffKeyMessage = { v: 1, type: HANDOFF_KEY_TYPE, key }
  window.parent.postMessage(message, walletOrigin())
}
