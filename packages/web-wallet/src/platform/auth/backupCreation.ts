import type { BackupPasskeyRefusal } from "@obsidion/front-core"
import type { PasskeyCeremony } from "./passkey/ceremony/passkeyCeremony"
import type {
  BackupPasskeyCreation,
  CeremonyObserver,
  runBackupPasskeyCreation,
} from "./passkey/drivers"
import { BackupPasskeyRefusedError } from "./passkey/refusals/passkeyErrors"

/** A created backup passkey with the PRF output the master key is sealed under. */
export type BackupCreation = BackupPasskeyCreation

/**
 * Creates a backup passkey on `ceremony` and reads its PRF, or refuses it with the credential
 * forgotten: `runBackupPasskeyCreation` in production, a fake in tests.
 */
export type BackupCreationDriver = typeof runBackupPasskeyCreation

/**
 * Runs one add attempt and reports it once it settles. It hands `run` the ceremony to create on
 * and the observer to pass to the driver, so a refusal or a passkey whose response failed to
 * decode is still described.
 */
export type BackupAddTracker = <T>(
  run: (ceremony: PasskeyCeremony, observe: CeremonyObserver) => Promise<T>,
) => Promise<T>

/** A security key refused the backup passkey for want of PRF, which a phone's passkey has. */
export const securityKeyWithoutPrf = (error: unknown): boolean =>
  error instanceof BackupPasskeyRefusedError && error.kind === "key-no-prf"

/** The device's refusal of a backup passkey, in its own words; undefined for any other error. */
export const backupRefusal = (error: unknown): BackupPasskeyRefusal | undefined =>
  error instanceof BackupPasskeyRefusedError
    ? { words: error.message, removalAdvice: error.removalAdvice }
    : undefined
