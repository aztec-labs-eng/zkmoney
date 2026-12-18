import keys from "@obsidion/wallet-features/backupPasskey/screens/KeysScreen/KeysScreen.copy"
import { copy as secondKey } from "../SecondKeySheet/SecondKeySheet.copy"
import { copy as wayIn } from "../WayInSheet/WayInSheet.copy"

/** `{tag}` is a tag without its @. Each passkey's role is the web's Passkeys screen's. */
export const copy = {
  title: wayIn.logInAs,
  lead: {
    two: "Either passkey opens the same wallet.",
    // Proposed copy, pending review (MOB-243): one passkey beside this phone's phone key.
    twoKeys: "Either key opens the same wallet.",
    more: "Any of them opens the same wallet.",
  },
  role: { signUp: keys.roles["sign-up"], backup: keys.roles.backup, unknown: keys.roles.unknown },
  numbered: "Backup passkey {number}",
  lastUsed: "Last used",
  securityKey: "Security key",
  /** This phone's phone key for the account, named as the sign-up's ready card names it. */
  phoneKey: secondKey.ready.phoneKey,
  phoneKeyPlace: secondKey.ready.phoneKeyPlace,
}
