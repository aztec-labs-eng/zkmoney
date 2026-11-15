import { requireNativeModule, type NativeModule } from "expo"

type Events = {
  /** The wallet page's state, as JSON; null when iOS ended the page's process. */
  onState(event: { state: string | null }): void
}

/** The hidden web view that runs the wallet page. Text crosses it as JSON. */
declare class WalletEngineModule extends NativeModule<Events> {
  /** Starts the page if it is not running, and resolves with the last state it posted. */
  start(): Promise<string | null>
  /** The page's reply to `method`. Rejects when the page cannot answer. */
  request(method: string, params: string): Promise<string>
  /** The domain iOS can be asked passkeys for. Null before iOS 18, or when the page names none. */
  passkeyDomain(): string | null
  /**
   * Asks iOS for a passkey and hands its answer to the page's `signIn`. Resolves with the page's
   * reply, or null when the user dismissed the sheet. Rejects when iOS could not ask, or the
   * page could not take the answer.
   */
  signInWithPasskey(): Promise<string | null>
}

export default requireNativeModule<WalletEngineModule>("WalletEngine")
