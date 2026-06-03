import { requireNativeModule } from "expo"

/**
 * Typed facade over the native `ICloudBackup` module (Unit 3 / R10).
 *
 * The native module is iOS-only; under vitest / other platforms it is absent,
 * so the facade degrades gracefully (isICloudAvailable -> false, mutating ops
 * throw a typed `unavailable` error). Native reject codes are normalised to the
 * stable {@link ICloudBackupErrorKind} categories the UI maps to copy (R9).
 */

/** Stable categories the UI maps to user-facing copy (R9). */
export type ICloudBackupErrorKind =
  | "unavailable" // iCloud off / not signed in / capability missing
  | "not-downloaded" // present in iCloud, not yet pulled to this device
  | "quota-full"
  | "not-found"
  | "io"

export class ICloudBackupError extends Error {
  readonly kind: ICloudBackupErrorKind
  constructor(kind: ICloudBackupErrorKind, message: string) {
    super(message)
    this.name = "ICloudBackupError"
    this.kind = kind
  }
}

export type DownloadingStatus = "not-downloaded" | "current"
export type ICloudPayloadKind = "archive" | "sidecar"

export interface ICloudObjectStat {
  exists: boolean
  sizeBytes: number
}

interface ICloudBackupNative {
  isICloudAvailable(): Promise<boolean>
  writePair(name: string, archiveB64: string, sidecarB64: string): Promise<void>
  read(name: string, kind: ICloudPayloadKind): Promise<string>
  getDownloadingStatus(name: string): Promise<string>
  startDownloading(name: string): Promise<void>
  stat(name: string): Promise<ICloudObjectStat>
  delete(name: string): Promise<void>
  deleteAll(): Promise<void>
}

/** Maps a native reject `code` to a stable, user-mappable error kind. */
export function mapICloudError(err: unknown): ICloudBackupError {
  if (err instanceof ICloudBackupError) return err
  const code =
    typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined
  const message = err instanceof Error ? err.message : String(err)
  switch (code) {
    case "NOT_AVAILABLE":
    case "NOT_SIGNED_IN":
      return new ICloudBackupError("unavailable", message)
    case "NOT_DOWNLOADED":
      return new ICloudBackupError("not-downloaded", message)
    case "QUOTA_FULL":
      return new ICloudBackupError("quota-full", message)
    case "NOT_FOUND":
      return new ICloudBackupError("not-found", message)
    default:
      return new ICloudBackupError("io", message)
  }
}

/** Normalises the native downloading-status string to our union. */
export function parseDownloadingStatus(native: string): DownloadingStatus {
  return native === "current" ? "current" : "not-downloaded"
}

let nativeModule: ICloudBackupNative | null = null
try {
  nativeModule = requireNativeModule("ICloudBackup")
} catch {
  nativeModule = null // iOS-only; absent under test / other platforms
}

function requireNative(): ICloudBackupNative {
  if (!nativeModule) {
    throw new ICloudBackupError("unavailable", "iCloud backup is not available on this platform")
  }
  return nativeModule
}

export const ICloudBackup = {
  /** True only when a ubiquity container resolves (capability granted + signed in). */
  async isICloudAvailable(): Promise<boolean> {
    if (!nativeModule) return false
    try {
      return await nativeModule.isICloudAvailable()
    } catch {
      return false
    }
  },

  /** Atomically write the archive + its commit-point sidecar (base64). */
  async writePair(name: string, archiveB64: string, sidecarB64: string): Promise<void> {
    try {
      await requireNative().writePair(name, archiveB64, sidecarB64)
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  /** Read one object (`archive` | `sidecar`) as base64. */
  async read(name: string, kind: ICloudPayloadKind): Promise<string> {
    try {
      return await requireNative().read(name, kind)
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  async getDownloadingStatus(name: string): Promise<DownloadingStatus> {
    try {
      return parseDownloadingStatus(await requireNative().getDownloadingStatus(name))
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  async startDownloading(name: string): Promise<void> {
    try {
      await requireNative().startDownloading(name)
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  async stat(name: string): Promise<ICloudObjectStat> {
    try {
      return await requireNative().stat(name)
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  async delete(name: string): Promise<void> {
    try {
      await requireNative().delete(name)
    } catch (err) {
      throw mapICloudError(err)
    }
  },

  /** Delete the entire backup directory in the current build's container (R15). */
  async deleteAll(): Promise<void> {
    try {
      await requireNative().deleteAll()
    } catch (err) {
      throw mapICloudError(err)
    }
  },
}
