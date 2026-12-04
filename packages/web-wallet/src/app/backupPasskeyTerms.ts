import type { BackupAddChoice, BackupAddOptions, UserAgentInfo } from "@obsidion/passkey-web"

type PasskeyAddChoice = BackupAddChoice
type PasskeyAddOptions = BackupAddOptions

declare module "@obsidion/wallet-features/flows/identity/backupPasskeyTerms" {
  interface BackupPasskeyTerms {
    choice: PasskeyAddChoice
    options: PasskeyAddOptions
    device: UserAgentInfo
  }
}
