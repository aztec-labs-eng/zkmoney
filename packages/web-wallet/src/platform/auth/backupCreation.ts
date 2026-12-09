import type {
  BackupPasskeyCreation,
  runBackupPasskeyCreation,
  runExistingBackupAssertion,
} from "@obsidion/passkey-web"

/** A created backup passkey with the PRF output the master key is sealed under. */
export type BackupCreation = BackupPasskeyCreation

/**
 * Creates a backup passkey on `ceremony` and reads its PRF, or refuses it with the credential
 * forgotten: `runBackupPasskeyCreation` in production, a fake in tests.
 */
export type BackupCreationDriver = typeof runBackupPasskeyCreation

/**
 * Picks a backup passkey the account already has and reads its PRF and public key:
 * `runExistingBackupAssertion` in production, a fake in tests.
 */
export type ExistingBackupDriver = typeof runExistingBackupAssertion
