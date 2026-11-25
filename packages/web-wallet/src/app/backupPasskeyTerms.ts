import type { BackupAddChoice, BackupAddOptions, UserAgentInfo } from "@obsidion/passkey-web"

type PasskeyAddChoice = BackupAddChoice
type PasskeyAddOptions = BackupAddOptions

declare module "@obsidion/wallet-features/flows/backupPasskey/backupScreen" {
  interface BackupPasskeyTerms {
    choice: PasskeyAddChoice
    options: PasskeyAddOptions
    device: UserAgentInfo
  }
}
