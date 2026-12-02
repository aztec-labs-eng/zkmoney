import { useMemo } from "react"
import {
  memoryStore,
  NO_SERVICE,
  serviceStatus,
  type RotationDrive,
  type ServiceStatus,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { rotationDepsRead, type BackupRotationWork } from "./backupRotationTask"

const NO_DRIVES = memoryStore<ReadonlyMap<string, RotationDrive>>(new Map()).readonly

/** The drive of `owner`'s record; undefined while the session drives none. */
export function useRotationDrive(
  work: BackupRotationWork | null,
  owner: string,
): RotationDrive | undefined {
  return useStore(work?.drives ?? NO_DRIVES, (drives) => drives.get(owner.toLowerCase()))
}

/** Every owned record's drive, by lowercased owner. */
export function useRotationDrives(
  work: BackupRotationWork | null,
): ReadonlyMap<string, RotationDrive> {
  return useStore(work?.drives ?? NO_DRIVES)
}

/**
 * Whether the rotation flow's dependencies for `owner` are built, which reading them starts, and
 * what a failed one retries: the account's unlock when that failed, else their build.
 */
export function useRotationDeps(
  work: BackupRotationWork | null,
  owner: string | undefined,
): { status: ServiceStatus; retry(): void } {
  const deps = useMemo(() => (work && owner ? work.deps(owner) : undefined), [work, owner])
  const read = rotationDepsRead(
    useStore(work?.account ?? NO_SERVICE, serviceStatus),
    useStore(deps ?? NO_SERVICE, serviceStatus),
  )
  return {
    status: read.status,
    retry: () => (read.retries === "account" ? work?.account.retry() : deps?.retry()),
  }
}
