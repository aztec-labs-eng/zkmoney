import type { PrfSlot } from "@obsidion/core/types"
import type {
  CeremonyObserver,
  DevicePosture,
  PasskeyAssertResult,
  PasskeyCeremony,
  PasskeyCreateResult,
  UserAgentInfo,
} from "@obsidion/passkey-web"

/** What the creation driver is told: the relying party, the user and the device it runs on. */
export type BackupCreationOptions = {
  posture: DevicePosture
  rpId: string
  rpName: string
  userName: string
  userAgent?: UserAgentInfo
  /** Provider ids admitted beyond the measured set; a test seam, empty in production. */
  extraProviders?: readonly string[]
  /** The challenge the follow-up assertion signs when creation returned no PRF. */
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
  /** Ends the creation wherever it is, its follow-up prompt included. */
  signal?: AbortSignal
}

/** A created backup passkey with the PRF output the master key is sealed under. */
export type BackupCreation = {
  created: PasskeyCreateResult
  /** The assertion that read the PRF when the creation returned none. */
  chained?: PasskeyAssertResult
  slot: PrfSlot
  prfOutput: Uint8Array
  securityKey: boolean
}

/**
 * Creates a backup passkey on `ceremony` and reads its PRF, or refuses it with the credential
 * forgotten. This build ships without one (`unavailableBackupCreation`).
 */
export type BackupCreationDriver = (
  ceremony: PasskeyCeremony,
  options: BackupCreationOptions,
) => Promise<BackupCreation>

/**
 * Runs one add attempt and reports it once it settles. It hands `run` the ceremony to create on
 * and the observer to pass to the driver, so a refusal or a passkey whose response failed to
 * decode is still described.
 */
export type BackupAddTracker = <T>(
  run: (ceremony: PasskeyCeremony, observe: CeremonyObserver) => Promise<T>,
) => Promise<T>

/** This build has no creation driver: the add stops at its first step with this error. */
export class BackupCreationUnavailableError extends Error {
  constructor() {
    super("This version cannot create a backup passkey yet.")
    this.name = "BackupCreationUnavailableError"
  }
}

export const unavailableBackupCreation: BackupCreationDriver = async () => {
  throw new BackupCreationUnavailableError()
}
