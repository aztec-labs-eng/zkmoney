import type { PhoneReach } from "./passkey/browser/passkeyCapabilities"
import { currentUserAgentInfoSync } from "./passkey/browser/userAgentInfo"
import { keptPasskeyApiFor } from "./passkey/ceremony/nativeLock"
import { passkeyExtensionFor } from "./passkey/ceremony/passkeyCeremony"
import { type BackupAddOptions, backupAddOptionsFor } from "./passkey/options/backupAddOptions"
import { ignoresHintsFor } from "./passkey/options/signUpOptions"

/** The Passkeys sheet's backup options for what the probe said, with this page's own reads taken now. */
export function backupAddSheetOptions(input: { reach: PhoneReach }): BackupAddOptions {
  const ua = currentUserAgentInfoSync()
  return backupAddOptionsFor({
    reach: input.reach,
    extension: passkeyExtensionFor(),
    protonKept: keptPasskeyApiFor("create") !== undefined,
    ignoresHints: ignoresHintsFor(ua),
    os: ua.osFamily,
  })
}
