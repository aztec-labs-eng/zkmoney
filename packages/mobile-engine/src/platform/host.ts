import { bestEffort } from "@obsidion/core/errors"
import type { EngineState } from "../protocol"

interface WebKitScope {
  webkit?: { messageHandlers?: { zkmEngine?: { postMessage(message: unknown): Promise<unknown> } } }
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
