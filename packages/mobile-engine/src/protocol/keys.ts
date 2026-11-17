/** The account's passkeys, as Settings → Passkeys lists them. KEY.1. */

/** What a key on the account is: the sign-up passkey, a backup, or a key neither layout names. */
export type EngineKeyRole = "sign-up" | "backup" | "unknown"

/** One key the account lists on Ethereum. */
export interface EngineKeyRow {
  /** 64-byte x‖y hex. */
  pubkeyHex: string
  role: EngineKeyRole
  /** The passkey that signed in on this page, which signs the account's payments. */
  signsHere: boolean
  /** The passkey manager's name, known only for a passkey this launch created. */
  provider?: string
}

/**
 * The account's keys. `loading` while the first read, or the one a retry asked for, is out;
 * `unreadable` when it failed, which `keysAction` reads again; `unverified` while no registered
 * account is at the address, so the account lists no key yet.
 */
export type EngineKeys =
  | { status: "loading" | "unreadable" | "unverified" }
  | {
      status: "ready"
      /** At most 8, in the order L1 lists them. */
      rows: EngineKeyRow[]
      /** Every key the account holds, which can be more than `rows` shows. */
      count: number
      /** The list on screen is being read again. */
      refreshing?: true
    }

/** Reads the keys again, as opening the sheet or its Try again does. */
export type KeysAction = { action: "read" }

export interface KeysRequests {
  /** The first one makes `account.keys` appear. The slice carries the outcome. */
  keysAction: { params: KeysAction; result: null }
}
