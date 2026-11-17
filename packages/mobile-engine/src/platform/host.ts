import { bestEffort } from "@obsidion/core/errors"
import type { EngineState, PasskeySignature } from "../protocol"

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

/**
 * Tells the app that the page's work began, with true, and that the last of it ended, so the app
 * holds background time in between (docs/mobile/README.md, "Leaving the app"). A plain browser has
 * no app.
 */
export function nativeHold(scope: WebKitScope): ((held: boolean) => void) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return (held) =>
    void bestEffort("unknown", handler.postMessage({ kind: "work", body: held ? "start" : "end" }))
}

/** The signed-in passkey's signature over `hash`, or nothing when the user closed its sheet. */
export type NativeSign = (hash: Uint8Array) => Promise<PasskeySignature | undefined>

/** The app's signer (docs/mobile/README.md, "Signing a payment"). A plain browser has none. */
export function nativeSign(scope: WebKitScope): NativeSign | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return async (hash) => {
    const body = Buffer.from(hash).toString("hex")
    const reply = await handler.postMessage({ kind: "sign", body })
    // The app replies with JSON text, as it takes the page's: `null` for a closed sheet.
    return (JSON.parse(String(reply)) as PasskeySignature | null) ?? undefined
  }
}
