import { diagnosticText } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core"
import { isExtensionError } from "./extensionError"
import { isWalletConnectChainSwitchError } from "./walletConnectError"

const WALLETCONNECT_PROPOSAL_EXPIRED = "Proposal expired"
const BROWSER_NOTICES: ReadonlySet<string> = new Set([
  "Script error.",
  "ResizeObserver loop completed with undelivered notifications.",
])

/**
 * Reports the page's uncaught errors and promise rejections for as long as it lives: nothing caught
 * them, so no screen owns them.
 */
export function reportUncaught(report: PlatformErrors["report"]): void {
  window.addEventListener("error", (e) => {
    if (isExtensionError(e.filename, e.error)) return
    if (e.error == null && BROWSER_NOTICES.has(diagnosticText(e))) return
    report(e.error ?? diagnosticText(e), "unhandled")
  })
  window.addEventListener("unhandledrejection", (e) => {
    if (isExtensionError(undefined, e.reason)) return
    e.preventDefault() // handled: keep the default console spam down
    if (e.reason instanceof Error && diagnosticText(e.reason) === WALLETCONNECT_PROPOSAL_EXPIRED)
      return
    if (isWalletConnectChainSwitchError(e.reason)) return
    report(e.reason, "unhandled")
  })
}
