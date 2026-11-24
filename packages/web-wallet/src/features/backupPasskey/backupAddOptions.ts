import {
  type BackupAddChoice,
  type BackupAddOptions,
  type PhoneReach,
  type UserAgentInfo,
  backupAddOptionsFor,
  currentUserAgentInfoSync,
  ignoresHintsFor,
  keptPasskeyApiFor,
  passkeyExtensionFor,
} from "@obsidion/passkey-web"

/** The Passkeys sheet's backup options for what the probe said, with this page's own reads taken now. */
export function backupAddSheetOptions(input: {
  reach: PhoneReach
  signUpManager?: string
}): BackupAddOptions {
  const ua = currentUserAgentInfoSync()
  return backupAddOptionsFor({
    reach: input.reach,
    extension: passkeyExtensionFor(),
    protonKept: keptPasskeyApiFor("create") !== undefined,
    ignoresHints: ignoresHintsFor(ua),
    os: ua.osFamily,
    ...(input.signUpManager && { signUpManager: input.signUpManager }),
  })
}

type PasskeyAddChoice = BackupAddChoice
type PasskeyAddOptions = BackupAddOptions

declare module "@obsidion/wallet-features/engine/backupPasskey/backupScreen" {
  interface BackupPasskeyTerms {
    choice: PasskeyAddChoice
    options: PasskeyAddOptions
    device: UserAgentInfo
  }
}
