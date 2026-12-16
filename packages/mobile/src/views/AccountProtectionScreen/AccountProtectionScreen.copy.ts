import type { ProtectionKey } from "@obsidion/mobile-engine/protocol"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import type { ProtectionCopy } from "../../logic/protection/protection"
import type { PlaceCopy } from "../../logic/secondKey/secondKey"
import { copy as secondKey } from "../SecondKeySheet/SecondKeySheet.copy"

/** Whether the phone is an iPhone, by how it checks its owner. */
type Phone = UnlockMethod["kind"]

// Proposed copy, pending review: P4's copy table (ZKT-1002), and every string the table lacks.

// P4.4 and P4.5's line for a passkey that syncs.
const anyDevice = "Works on any device"
// Not in the table: a backup passkey signed in on this phone, or the account has one.
const backupPasskey = "Backup passkey"
// The account's first passkey while it has no second key to tell it from.
const onlyPasskey = "Passkey"

export const copy = {
  back: "Back",
  title: "Account protection",
  onAccount: "On this account",
  /** P4.4: the keys an account with one adds later. */
  add: {
    title: "Add a second key",
    phoneKey: (phone: Phone) =>
      phone === "biometrics"
        ? // Not in the table: P4.4's line, for Android.
          "Works only in the app on this phone. About 40 min and a network fee."
        : "Works only in the app on this iPhone. About 40 min and a network fee.",
    backupPasskey: "Works on any device. About 40 min and a network fee.",
    note: "Either one makes your protection Excellent. Adding a key now moves your account to a new address.",
  },
  /** The card's sentences the web's don't cover, by phone. */
  card: (phone: Phone): ProtectionCopy => ({
    poorPhone: secondKey.poorPhone,
    ready: secondKey.ready.sentence,
    passkeyOnly:
      phone === "biometrics"
        ? // Not in the table: P4.5's sentence, for Android.
          "Your account has 2 keys. On this phone, only your sign-up passkey works."
        : "Your account has 2 keys. On this iPhone, only your sign-up passkey works.",
  }),
  /**
   * The name of the passkey that signed in on this phone. Beside a second key, the account's first
   * is its sign-up passkey.
   */
  passkey: (backup: boolean, second?: ProtectionKey) =>
    backup ? backupPasskey : second ? secondKey.ready.passkey : onlyPasskey,
  /** The second key's name. Beside a backup that signed in, the passkey is the account's first. */
  keyName: (key: ProtectionKey, backup: boolean): string => {
    switch (key) {
      case "passkey":
        return backup ? secondKey.ready.passkey : backupPasskey
      case "unread":
        // Not in the table: a key the chain didn't name.
        return "Second key"
      default:
        return secondKey.ready.phoneKey
    }
  },
  // ZKT-1226's 2.1: the badge on the passkey that logged in on this phone, and on this phone's
  // phone key, which approves payments here.
  loggedIn: "Logged in",
  approvesPayments: "Approves payments",
  /** Where the account's passkey lives, under its name. */
  passkeyPlace: {
    ...secondKey.passkeyPlace,
    manager: `{manager} · ${anyDevice}`,
    synced: anyDevice,
  } satisfies PlaceCopy,
  /** Where each second key works, by phone. */
  keyPlace: (key: ProtectionKey, phone: Phone): string | undefined => {
    const here = phone === "biometrics" ? "This phone" : "This iPhone"
    switch (key) {
      case "phoneKey":
        return secondKey.ready.phoneKeyPlace[phone]
      case "stopped":
        // P2.8's row.
        return `${here} · Stopped working`
      case "otherPhone":
        // Not in the table: P4.5 names the phone, which the chain doesn't.
        return "Works only on the phone that made it"
      case "passkey":
        // Not in the table: P1's backup row.
        return anyDevice
      case "unread":
        return undefined
    }
  },
}
