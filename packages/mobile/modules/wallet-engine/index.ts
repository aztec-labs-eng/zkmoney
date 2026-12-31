import { requireNativeModule, type NativeModule } from "expo"

type Events = {
  /** The wallet page's state, as JSON; null when iOS ended the page's process. */
  onState(event: { state: string | null }): void
  /**
   * On iOS, the app can no longer follow the work it described while the person is away: no step
   * followed the native proof, or the page stopped answering (`AppLifecycle.stall`).
   */
  onWorkStalled(event: Record<string, never>): void
  /**
   * On iOS, the work the app described ended, `sent` or not, as its continued processing task ends:
   * the app said how, or the page's work ended with no word from the app, or the page loaded again
   * (`AppLifecycle.describedWorkEnded`).
   */
  onWorkEnded(event: { sent: boolean }): void
  /** The native prover took one of a proof's streamed steps (`AppLifecycle.provedPart`). */
  onProvedPart(event: Record<string, never>): void
  /**
   * On iOS, whether iOS holds the work the app described as a continued processing task, which it
   * shows in a Live Activity of its own. False before iOS 26, and when iOS refused the task
   * (`AppLifecycle.startBackgroundTask`).
   */
  onWorkHeld(event: { held: boolean }): void
}

/** The hidden web view that runs the wallet page. Text crosses it as JSON. */
declare class WalletEngineModule extends NativeModule<Events> {
  /** Starts the page if it is not running, and resolves with the last state it posted. */
  start(): Promise<string | null>
  /**
   * The page's reply to `method`. Rejects when the page cannot answer, with the code
   * `WalletEnginePageLost` when it took the request and went away before it replied.
   */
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
   * The page's reply to a second key's choice the user has just confirmed. The page may have the
   * phone make one phone key while the request runs. Rejects for a method that makes none.
   */
  requestPhoneKey(method: string, params: string): Promise<string>
  /**
   * The page's reply to a backup passkey the user has just chosen to add. The page may have the
   * phone create one passkey on a security key or in another password manager while the request
   * runs, and read it once. The sign-up passkey keeps signing. Rejects for a method that creates
   * none.
   */
  requestBackupPasskey(method: string, params: string): Promise<string>
  /**
   * Where this phone can make a backup passkey now, read at once: on a security key, which iOS
   * offers from 26.5, or in another password manager.
   */
  backupPasskeyPlaces(): ("securityKey" | "manager")[]
  /**
   * Whether this phone can make a phone key: a Secure Enclave with Face ID or Touch ID set up on
   * iOS, a strong fingerprint or face on Android. Read at once.
   */
  phoneKeyAvailable(): boolean
  /** The bundled page's passkey domain, null when it names none. */
  passkeyDomain(): string | null
  /**
   * The accounts the phone remembers, `[{ tag, credentialId, registering?, passkeys? }]` as JSON,
   * the last used first. Each sign-in or sign-up that opens an account with a tag puts it first,
   * and a sign-out keeps it. `registering` from a sign-up until `rememberRegistered`. `passkeys`
   * once a sign-in's or a reopen's reply named the account's passkeys.
   */
  rememberedAccounts(): string
  /**
   * Forgets the account whose last used passkey is `credentialId`, and the key the phone kept when
   * that is the last used account's.
   */
  forgetRememberedAccount(credentialId: string): void
  /** The passkeys the phone has seen on a security key, by id in base64url. Read at once. */
  securityKeyPasskeys(): string[]
  /** The account `tag` has registered its @tag, so the way in lists it with the others. */
  rememberRegistered(tag: string): void
  /**
   * The look the app's Settings picked, `{ theme }` as the JSON the app wrote, or null. An earlier
   * build's JSON may also hold a `background`, which the app ignores.
   * Read at once, so the app draws it on its first frame.
   */
  appearance(): string | null
  /**
   * Keeps the look the app's Settings picked, so the next launch opens in its theme before the app
   * draws, Android 12's splash screen included. Throws for anything but a JSON object.
   */
  setAppearance(json: string): void
  /**
   * How often the background check for payments runs while the app is away, in minutes, as
   * Settings picked. 60 until Settings picks one. Absent on platforms without background checks.
   */
  checkEvery?(): number
  /** Keeps how often the background check runs, from the app's next leave. */
  setCheckEvery?(minutes: number): void
  /**
   * Whether the daily digest is on: each morning, a notification with the last day's payments in
   * and out and what Savings earned. On until Settings turns it off. Absent on platforms without it.
   */
  dailyDigest?(): boolean
  /** Turns the daily digest on or off. */
  setDailyDigest?(on: boolean): void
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
   * The remembered accounts whose phone key can log in now, by their passkey's id, as JSON: each
   * one the phone remembered with its phone key's slot, whose slot holds a ready key. Read off the
   * main thread, with no prompt.
   */
  phoneKeySignIns(): Promise<string>
  /**
   * Asks Face ID, Touch ID, or a fingerprint or face for the phone key of the remembered account
   * whose passkey is `credentialId`, then hands the key, its secret among it, to the page's
   * `phoneKeySignIn`, once the page has loaded. Resolves with the page's reply, or null when the
   * person closed the check. Rejects when the key no longer opens
   * (`WalletEnginePhoneKeyInvalidated`), the phone holds none for the account
   * (`WalletEnginePhoneKeyMissing`), or the check can't approve it now (`WalletEnginePhoneKeyCheck`).
   * The secret never reaches JavaScript. The account's passkey signs its payments from then on.
   */
  signInWithPhoneKey(credentialId: string): Promise<string | null>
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
   * page's reply. `cancelled` when the check ended with no answer, as when the person closed it,
   * `fallback` when they chose their passkey, `invalidated` when the key no longer opens and is
   * gone, and `none` when the phone keeps none. The key goes from the Keychain or the Keystore to
   * the page and never reaches JavaScript. Its passkey signs the account's payments from then on.
   */
  openKeptAccount(): Promise<
    | { outcome: "opened"; reply: string }
    | { outcome: "none" | "cancelled" | "fallback" | "invalidated" }
  >
  /**
   * What the system says of the page's work while it runs, how it ended once it has an `outcome`,
   * or null once the app has nothing to say. On iOS 26 and later the app holds that work as a
   * continued processing task, which iOS shows in the Dynamic Island and on the Lock Screen with
   * these words, until it ends. On Android the work's notification says them, and the first
   * payment asks the person to let the app post notifications. `stalled` is what they say once the
   * app can no longer follow the work while it is away: on iOS when no step follows the native
   * proof, on Android when the work's service ran out of time.
   */
  describeWork?(
    words: {
      title: string
      subtitle: string
      done: number
      total: number
      outcome?: "sent" | "failed"
      stalled?: string
      /** The payment's kind, and the bar its steps' usual times draw (`workBar` in `workPace.ts`). */
      kind: string
      bar?: {
        marks: number[]
        steps: { front: number; away: number; parts?: number }[]
        waitingEnd: number
        tail: number
      }
      /** The first step waits on the network or the passkey, before its work starts. */
      waiting?: boolean
    } | null,
  ): void
  /**
   * On Android, what the notification says while the page's work that is no payment runs, or null
   * once none has words. Android first shows it after 10 seconds, and a payment's words replace it.
   */
  nameWork?(title: string | null): void
  /** How long each payment step took on this phone, as JSON, kept for the next launch. */
  workPace?(): string | null
  /** Keeps how long each payment step took on this phone. */
  setWorkPace?(json: string): void
  /**
   * Whether the phone lets the app show a payment while the person is away from it, read at once:
   * Live Activities on iOS, notifications on Android.
   */
  canShowWork?(): boolean
  /**
   * Lets the person change that. On Android it asks to post notifications while Android still lets
   * the app ask; otherwise, and always on iOS, it opens the app's page in the phone's settings.
   */
  changeShowingWork?(): void
  /**
   * Whether iOS lets the app post notifications, as its background check for payments does, read at
   * once. Absent on Android, whose `canShowWork` says so.
   */
  canNotify?(): boolean
  /**
   * Asks the person to allow them the first time, and opens the app's notification settings after
   * that. Resolves once they answered or the settings opened.
   */
  changeNotifying?(): Promise<void>
}

export default requireNativeModule<WalletEngineModule>("WalletEngine")
