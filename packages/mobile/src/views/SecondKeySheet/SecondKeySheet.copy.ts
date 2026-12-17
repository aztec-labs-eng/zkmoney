import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import signupBackup from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import type { PlaceCopy, ReadyCopy } from "../../logic/secondKey/secondKey"

// Proposed copy, pending review: P4's copy table (ZKT-1002), and every string the table lacks.
export const copy = {
  title: "Add a second key",
  subtitle: "Free now during setup. Adding one later has a fee.",
  /** The phone key's option, by how the phone checks its owner. */
  phoneKey: {
    faceID: {
      title: "Use this iPhone",
      line: "A phone key for Face ID payments. Works only in the app on this iPhone.",
    },
    // Not in the table: its Face ID line, for an iPhone with Touch ID.
    touchID: {
      title: "Use this iPhone",
      line: "A phone key for Touch ID payments. Works only in the app on this iPhone.",
    },
    biometrics: {
      title: "Use this phone",
      line: "Your fingerprint or face approves payments. Works only in the app on this phone.",
    },
  } satisfies Record<UnlockMethod["kind"], { title: string; line: string }>,
  // Not in the table: the Poor sentence for a passkey on this phone alone. The web's says computer.
  poorPhone:
    "Your only passkey is on this phone. Reset it or switch phones and you lose your account.",
  /** The backup passkey's option, by the places the phone offers. */
  backupPasskey: {
    title: "Add a backup passkey",
    both: "On a security key or another password manager. Works on any device.",
    // Not in the table: for an iPhone that can't use a security key's PRF, below iOS 26.5.
    manager: "In another password manager. Works on any device.",
  },
  /** Where the backup passkey goes (P1.2). */
  place: {
    title: signupBackup.backup.createTitle,
    /** Why it goes elsewhere, by where the sign-up's passkey lives. `manager` takes `{manager}`. */
    lead: {
      securityKey: signupBackup.backup.leadKey,
      thisDevice: signupBackup.backup.leadDevice,
      manager: signupBackup.backup.leadManager,
      // Not in the table: for a passkey whose answer named no manager.
      unnamed:
        "Save it somewhere other than your password manager, so losing access to it never locks you out.",
    },
    securityKey: {
      title: "A security key",
      /** How the key reaches the phone, by platform. */
      line: {
        ios: "Hold it near the top of your iPhone, or plug it in.",
        // Not in the table: Android's line.
        android: "Hold it to your phone, or plug it in.",
      },
    },
    /** `line` takes `{manager}`, the example, which the sheet leaves out where the passkey is. */
    manager: { title: "Another password manager", line: "Like {manager}.", example: "1Password" },
    /** The sign-up passkey's manager, which can't hold the backup. */
    held: "Already holds your sign-up passkey. A backup there adds no protection.",
    note: "Your backup is part of your account from the start, so it never has to move.",
  },
  notNow: "Not now",
  // Not in the table: the phone key didn't go on, and the sheet stays with Try again.
  failed: "Your second key wasn't added.",
  /** After `failed`, for a backup passkey the app saved before the add failed: the web's line. */
  leftover: panelCopy.leftoverPasskey,
  ready: {
    title: "Your account is ready",
    /** The Excellent sentence, by where the passkey lives. */
    sentence: {
      named:
        "Your account has 2 keys. If you lose this phone, your sign-up passkey opens your account. If you lose access to {manager}, this phone still does.",
      // Not in the table: for a passkey whose answer named no manager.
      unnamed:
        "Your account has 2 keys. If you lose this phone, your sign-up passkey opens your account. If you lose access to your password manager, this phone still does.",
      // Not in the table: for a passkey on a security key, or on this phone alone.
      unsynced:
        "Your account has 2 keys. If you lose access to one, the other still opens your account.",
    } satisfies ReadyCopy,
    /** With a backup passkey: either passkey opens the account. */
    lead: signupBackup.accountReady.lead,
    passkey: signupBackup.accountReady.signup,
    phoneKey: "Phone key",
    backup: signupBackup.accountReady.backup,
    /** Where the phone key lives, and what approves it, by how the phone checks its owner. */
    phoneKeyPlace: {
      faceID: "This iPhone · Face ID",
      // Not in the table: the Face ID line, for an iPhone with Touch ID.
      touchID: "This iPhone · Touch ID",
      // Not in the table: the Face ID line, for Android.
      biometrics: "This phone · Fingerprint or face",
    } satisfies Record<UnlockMethod["kind"], string>,
    done: "Done",
  },
  /** Where the sign-up's passkey lives, under its name on the ready card. */
  passkeyPlace: {
    securityKey: signupBackup.passkey.securityKey,
    thisDevice: signupBackup.passkey.thisDeviceDetail,
    manager: "{manager} · Syncs",
    synced: signupBackup.passkey.synced,
  } satisfies PlaceCopy,
}
