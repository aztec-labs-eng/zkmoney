import type {
  BackupPasskeyCreation,
  CeremonyObserver,
  PasskeyCeremony,
  runBackupPasskeyCreation,
  runExistingBackupAssertion,
} from "@obsidion/passkey-web"

export type BackupCreation = BackupPasskeyCreation

export type BackupCreationDriver = typeof runBackupPasskeyCreation

export type ExistingBackupDriver = typeof runExistingBackupAssertion

export type BackupAddTracker = <T>(
  run: (ceremony: PasskeyCeremony, observe: CeremonyObserver) => Promise<T>,
) => Promise<T>
