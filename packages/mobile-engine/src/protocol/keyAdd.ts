/** A later key's add on an account with one key: P4.4's options, P1.7's cost and P1.8's tracker. */
import type { BackupPlace } from "./passkeyCreation"
import type { EngineDollars } from "./savings"

/** The key a later add makes: this phone's key, or a backup passkey where the person picked. */
export type KeyAddKey = { key: "phoneKey" } | { key: "backupPasskey"; where: BackupPlace }

/** A step that failed, as the app words it. `kind` and `step` are wallet-features' own. */
export interface KeyAddFailure {
  kind: string
  step?: string
  /** The add took its funding before it failed. */
  charged: boolean
  /** A passkey was saved on the phone before the failure, and the account never lists it. */
  leftover?: true
  /** The error's `WalletError` code. */
  code?: string
  /** The id `sendReport` sends it under, for a failure that is a fault. */
  report?: string
}

/** What a failed step's buttons do, as the web's failure sheet has them. */
export type KeyAddMove =
  /** Runs the failed step again. */
  | "retry"
  /** Back to the screen under the failure. */
  | "back"
  /** Drops the saved attempt. */
  | "cancel"
  /** Drops the attempt where it can, and reads the account's keys again. */
  | "keys"
  /** Asks the chain again. */
  | "check"
  | "report"
  | "close"

/** What holds the add from starting, in the web's order. */
export type KeyAddHold =
  /** Only the account's first passkey can sign the add, and another key signed in. */
  | { kind: "firstPasskey" }
  /** The account's @tag is still registering. */
  | { kind: "registered" }
  /** The network has no route that adds a key. */
  | { kind: "route" }
  /** A Savings move has yet to land. */
  | { kind: "savings" }
  /** A withdrawal has yet to land. */
  | { kind: "withdrawal" }
  /** An open paylink can't be taken back yet. */
  | { kind: "link" }
  /** The balance can't pay the add's funding. */
  | { kind: "balance"; need: EngineDollars; have: EngineDollars }
  /** The balance can't move in the parts the add plans. */
  | { kind: "pieces" }
  /** The page has yet to read the account in full. */
  | { kind: "synced" }
  /** The sponsored rail has too few sends left this period. */
  | { kind: "uses" }

/** One thing step 4 does: the paylinks it takes back, then each balance it moves. */
export interface KeyAddMoveRow {
  kind: "links" | "funds" | "main" | "savings" | "other"
  /** The paylinks taken back. */
  count?: number
  state: "done" | "sending" | "next" | "confirming" | "todo"
}

/** The add's screen, as wallet-features' `selectBackupScreen` picks it. */
export type EngineKeyAdd =
  /** A read is out. */
  | { screen: "loading" }
  /** A read failed: `keyAdd`'s `retryRead` reads it again. */
  | { screen: "unreadable"; read: "keys" | "records" | "deps" | "entry" }
  /**
   * P4.4: the account's keys, `count` of them on L1. `phoneKey` while this phone may make the
   * account a phone key, and `checking` while the add's conditions are read after `start`.
   */
  | { screen: "keys"; count: number; phoneKey: boolean; checking: boolean; busy: boolean }
  /** P1.7: what the add costs and how long it takes, before its first prompt. */
  | { screen: "intro"; seconds: number; fee?: EngineDollars; links: number; busy: boolean }
  /** What holds the add from starting. */
  | { screen: "held"; holds: KeyAddHold[] }
  /**
   * P1.8: the attempt at `step` of four, 1 being the key saved. `ask` is what the person's tap does
   * next: `approve` signs the change, `fund` pays for it, `move` approves the next part of the move
   * and `retry` sends it again. `left` is the wait in seconds once paid.
   */
  | {
      screen: "tracker"
      step: 2 | 3 | 4
      /** The key the saved attempt adds. */
      key?: KeyAddKey["key"]
      ask?: "approve" | "fund" | "move" | "retry"
      left?: number
      /** What the funding costs, while `ask` is `fund`. */
      due?: EngineDollars
      /** What the add charged, once its funding went out. */
      paid?: EngineDollars
      /** Where the backup passkey went: a security key, or the manager its answer named. */
      savedIn?: { securityKey: true } | { manager: string }
      /** Step 4 as rows, once there is something to move. */
      rows?: KeyAddMoveRow[]
      /** The pay's approval covers every part of the move. */
      automatic?: true
      delay?: "route" | "uses" | "late"
      busy: boolean
      checking: boolean
      canCancel: boolean
      failure?: KeyAddFailure
    }
  /** The key is added. */
  | { screen: "done"; key?: KeyAddKey["key"]; paid?: EngineDollars }
  /** The add ended with its funding held at its deposit address, on its way back, or back. */
  | { screen: "recovery"; state: "held" | "sent" | "recovered" }
  /**
   * A step failed, over the screen it stopped: `sheet` words it, and `primary` and `secondary` are
   * its buttons, as the web's failure sheet has them.
   */
  | {
      screen: "failed"
      failure: KeyAddFailure
      sheet: "closed" | "refused" | "changed" | "failed" | "fees" | "damaged" | "mismatch"
      primary?: KeyAddMove
      secondary?: KeyAddMove
      key?: KeyAddKey["key"]
      canCancel: boolean
      busy: boolean
    }

/** A tap on the add that signs nothing: `start` opens the cost, `leave` goes back to the keys. */
export type KeyAddAction =
  | { action: "start" }
  | { action: "leave" }
  | { action: "check" }
  | { action: "cancel" }
  | { action: "finish" }
  | { action: "dismiss" }
  | { action: "retryRead"; read: "keys" | "records" | "deps" | "entry" }

/** A step of the add that asks for the passkey's one signature. */
export type KeyAddSigned = { step: "approve" | "fund" | "move" | "retry" }

export interface KeyAddRequests {
  /** The add's taps that sign nothing. Each settles once its step ends; a failure shows on the screen. */
  keyAdd: { params: KeyAddAction; result: null }
  /** Makes the key the person picked and saves the attempt, from the tap that confirms it. */
  keyAddCreate: { params: KeyAddKey; result: null }
  /** The add's step that the passkey signs once. */
  keyAddSign: { params: KeyAddSigned; result: null }
}
