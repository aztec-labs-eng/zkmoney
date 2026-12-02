/** What the user set on this phone, which outlives a sign-out as the web wallet's device settings do. */

export interface EnginePrefs {
  /** The figures show as dots, as the web wallet's eye hides them. */
  hideBalances: boolean
  /**
   * Whether usage data leaves the phone: the web wallet's analytics consent, off until the person
   * turns it on. Unset until they answer the ask, which the app shows once after a sign-in.
   */
  analyticsConsent?: boolean
  /**
   * Face ID, Touch ID, or a fingerprint or face on Android opens the account at launch: the phone
   * keeps its key for them. Off, each launch asks for the passkey. On until the person turns it
   * off.
   */
  biometricUnlock: boolean
}

export interface PrefsRequests {
  /** Changes the settings it names, and keeps them for the next time the page opens. */
  savePrefs: { params: Partial<EnginePrefs>; result: null }
}
