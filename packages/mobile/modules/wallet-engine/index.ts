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
}

export default requireNativeModule<WalletEngineModule>("WalletEngine")
