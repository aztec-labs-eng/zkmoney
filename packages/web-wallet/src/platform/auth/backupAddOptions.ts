import {
  type BackupAddOptions,
  type PhoneReach,
  backupAddOptionsFor,
  currentUserAgentInfoSync,
  ignoresHintsFor,
  keptPasskeyApiFor,
  passkeyExtensionFor,
  providerNameFor,
  providerSlugFor,
} from "@obsidion/passkey-web"

/**
 * The Passkeys sheet's backup options for what the probe said, with this page's own reads taken now.
 * `signUpAaguid` is the sign-up passkey's, where this browser recorded it.
 */
export function backupAddSheetOptions(input: {
  reach: PhoneReach
  signUpAaguid?: string
}): BackupAddOptions {
  const ua = currentUserAgentInfoSync()
  const signUpManager = providerNameFor(input.signUpAaguid)
  return backupAddOptionsFor({
    reach: input.reach,
    extension: passkeyExtensionFor(),
    protonKept: keptPasskeyApiFor("create") !== undefined,
    ignoresHints: ignoresHintsFor(ua),
    os: ua.osFamily,
    ...(signUpManager && { signUpManager, signUpProvider: providerSlugFor(input.signUpAaguid) }),
  })
}
