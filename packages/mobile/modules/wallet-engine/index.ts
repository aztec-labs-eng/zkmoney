import { requireNativeModule, type NativeModule } from "expo"

type Events = {
  /** The wallet engine's state, as JSON; null when the engine was replaced. */
  onState(event: { state: string | null }): void
  /** A request for the engine, which `engineReply` answers by `id`. */
  onEngineRequest(event: { id: string; method: string; params: string }): void
  /** Where the app is, for the engine's `lifecycle`. */
  onEngineLifecycle(event: { event: string }): void
}

/** Relays the app's requests to the wallet engine in the app's JavaScript. Text crosses as JSON. */
declare class WalletEngineModule extends NativeModule<Events> {
  /** The passkey request and the signing policy, as `passkey.json` and `signing.json` hold them. */
  configure(passkey: string, signing: string): void
  /** A message from the engine: a state, a signature or passkey to ask for, the store key. */
  engineMessage(message: { kind: string; body?: string }): Promise<unknown>
  /** The engine's answer to `onEngineRequest`: its reply, or why it failed. */
  engineReply(id: string, reply: string | null, error: string | null): Promise<void>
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
  /** The bundled page's passkey domain, null when it names none. */
  passkeyDomain(): string | null
  /**
   * The accounts the phone remembers, `[{ tag, credentialId, registering? }]` as JSON, the last
   * used first. Each sign-in or sign-up that opens an account with a tag puts it first, and a
   * sign-out keeps it. `registering` from a sign-up until `rememberRegistered`.
   */
  rememberedAccounts(): string
  /**
   * Forgets the account whose passkey is `credentialId`, and the key the phone kept when that is
   * the last used account's.
   */
  forgetRememberedAccount(credentialId: string): void
  /** The account `tag` has registered its @tag, so the way in lists it with the others. */
  rememberRegistered(tag: string): void
  /**
   * The look the app's Settings picked, `{ theme, background }` as the JSON the app wrote, or null.
   * Read at once, so the app draws it on its first frame.
   */
  appearance(): string | null
  /**
   * Keeps the look the app's Settings picked, so the next launch opens in its theme before the app
   * draws, Android 12's splash screen included. Throws for anything but a JSON object.
   */
  setAppearance(json: string): void
  /** The app's version and build number: its bundle's on iOS, its package's on Android. */
  appVersion(): { version: string; build: string }
  /**
   * Asks iOS for a passkey and hands its answer to the page's `signIn`, once the page has loaded.
   * With `credentialId`, the remembered account's, iOS offers that passkey alone. Resolves with
   * the page's reply, or null when the user dismissed the sheet. Rejects when iOS could not ask,
   * Android had no passkey to offer (`WalletEngineNoPasskey`), the page did not load in time
   * (`WalletEnginePageNotLoaded`), or the page could not take the answer.
   */
  signInWithPasskey(credentialId: string | null): Promise<string | null>
  /**
   * Whether the phone keeps an account that opens with Face ID, Touch ID, or a fingerprint or face
   * on Android: one a sign-in kept, for the faces and fingers set up then. Read at once, so the
   * launch knows whether to show the passkey sheet. A false answer also deletes a key an earlier
   * install left on iOS, or one the phone can't open now.
   */
  keepsAccount(): boolean
  /**
   * How the phone checks its owner, read at once: Face ID or Touch ID on iOS, `biometrics` on
   * Android. `ready` when one is set up and the app may use it. Null with no such sensor.
   */
  unlockMethod(): { kind: "faceID" | "touchID" | "biometrics"; ready: boolean } | null
  /**
   * Asks for Face ID, Touch ID, or a fingerprint or face once the app is in front, then hands the
   * account the phone kept to the page's `reopen`, once the page has loaded. `opened` carries the
   * page's reply. `cancelled` when the person closed the check, `fallback` when they chose their
   * passkey, `invalidated` when the key no longer opens and is gone, and `none` when the phone
   * keeps none. The key goes from the Keychain or the Keystore to the page and never reaches
   * JavaScript. Its passkey signs the account's payments from then on.
   */
  openKeptAccount(): Promise<
    | { outcome: "opened"; reply: string }
    | { outcome: "none" | "cancelled" | "fallback" | "invalidated" }
  >
}

export default requireNativeModule<WalletEngineModule>("WalletEngine")
