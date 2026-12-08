import type { BackupAddChoice, BackupAddOptions, UserAgentInfo } from "@zkmoney/passkey-web"

type PasskeyAddChoice = BackupAddChoice
type PasskeyAddOptions = BackupAddOptions

declare module "@zkmoney/wallet-features/flows/identity/backupPasskeyTerms" {
  interface BackupPasskeyTerms {
    choice: PasskeyAddChoice
    options: PasskeyAddOptions
    device: UserAgentInfo
  }
}
