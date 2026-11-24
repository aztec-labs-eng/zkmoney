import { useSyncExternalStore } from "react"
import { RotationDriver, type RotationDrive } from "@obsidion/front-core"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1710
const driver = new RotationDriver()

/** The page's one driver of saved rotations; `BackupRotationMount` starts it for the session. */
export function getRotationDriver(): RotationDriver {
  return driver
}

/** What the driver holds for `owner`'s record; undefined while it drives none. */
export function useRotationDrive(owner: string): RotationDrive | undefined {
  return useSyncExternalStore(driver.subscribe, () => driver.drive(owner))
}

export function useRotationDrives(): ReadonlyMap<string, RotationDrive> {
  return useSyncExternalStore(driver.subscribe, driver.getSnapshot)
}
