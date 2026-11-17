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
  /**
   * The page's reply to a payment the user has just confirmed. The page may ask the passkey that
   * signed in for one signature while the request runs. Rejects for a method that sends nothing.
   */
  requestSigned(method: string, params: string): Promise<string>
  /**
   * The page's reply to a sign-up the user has just confirmed. The page may have iOS create one
   * passkey while the request runs, and that passkey signs from then on. Rejects for a method that
   * creates none.
   */
  requestCreating(method: string, params: string): Promise<string>
  /**
   * The words of the notification the app posts if it leaves the foreground now, while the page's
   * operation would pause with it. Nulls disarm it, once leaving loses nothing.
   */
  setLeaveNotice(title: string | null, body: string | null): Promise<void>
  /** The bundled page's passkey domain, null when it names none. */
  passkeyDomain(): string | null
  /**
   * Asks iOS for a passkey and hands its answer to the page's `signIn`. Resolves with the page's
   * reply, or null when the user dismissed the sheet. Rejects when iOS could not ask, or the
   * page could not take the answer.
   */
  signInWithPasskey(): Promise<string | null>
}

export default requireNativeModule<WalletEngineModule>("WalletEngine")
