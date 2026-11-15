import { bestEffort } from "@obsidion/core/errors"
import type { EngineState } from "../protocol"

/** The handlers the app's web view installs for the page. */
export interface WebKitScope {
  webkit?: {
    messageHandlers?: {
      zkmEngine?: { postMessage(message: unknown): Promise<unknown> }
      /** One for each native prover the app was built with, named by its Aztec major. */
      [prover: `zkmProverV${string}`]: { postMessage(steps: string): Promise<unknown> } | undefined
    }
  }
}

declare global {
  interface Window extends WebKitScope {}
}

/**
 * Posts a state to the app that hosts the page, through the handler its web view installs. The
 * state goes as JSON text, so the app reads what the page wrote. A plain browser has no host.
 */
export function nativeHost(scope: WebKitScope): ((state: EngineState) => void) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return (state) =>
    void bestEffort("unknown", handler.postMessage({ kind: "state", body: JSON.stringify(state) }))
}
