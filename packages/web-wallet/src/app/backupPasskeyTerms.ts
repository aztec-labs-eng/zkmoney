import type { UserAgentInfo } from "../platform/auth/passkey/browser/userAgentInfo"
import type {
  BackupAddChoice,
  BackupAddOptions,
} from "../platform/auth/passkey/options/backupAddOptions"

type PasskeyAddChoice = BackupAddChoice
type PasskeyAddOptions = BackupAddOptions

declare module "@obsidion/wallet-features/flows/backupPasskey/backupScreen" {
  interface BackupPasskeyTerms {
    choice: PasskeyAddChoice
    options: PasskeyAddOptions
    device: UserAgentInfo
  }
}
