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
