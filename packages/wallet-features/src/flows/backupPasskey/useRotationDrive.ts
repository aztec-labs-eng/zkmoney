import { useMemo } from "react"
import {
  memoryStore,
  NO_SERVICE,
  serviceStatus,
  type RotationDrive,
  type ServiceStatus,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { BackupRotationWork } from "./backupRotationTask"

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
 * the build again after a failed one.
 */
export function useRotationDeps(
  work: BackupRotationWork | null,
  owner: string | undefined,
): { status: ServiceStatus; retry(): void } {
  const deps = useMemo(() => (work && owner ? work.deps(owner) : undefined), [work, owner])
  return { status: useStore(deps ?? NO_SERVICE, serviceStatus), retry: () => deps?.retry() }
}
