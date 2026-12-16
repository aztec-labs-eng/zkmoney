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
  notNow: "Not now",
  // Not in the table: the phone key didn't go on, and the sheet stays with Try again.
  failed: "Your second key wasn't added.",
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
    passkey: signupBackup.accountReady.signup,
    phoneKey: "Phone key",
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
