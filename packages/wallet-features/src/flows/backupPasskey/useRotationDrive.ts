import { useSyncExternalStore } from "react"
import type { RotationDrive, RotationDriver, Session } from "@obsidion/front-core/headless"

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The session's driver of its saved rotations; the wallet's mount starts it for the session. */
    rotationDriver: RotationDriver
  }
}

type Drives = Pick<Session, "rotationDriver">

/** What the driver holds for `owner`'s record; undefined while it drives none. */
export function useRotationDrive(session: Drives, owner: string): RotationDrive | undefined {
  const driver = session.rotationDriver
  return useSyncExternalStore(driver.subscribe, () => driver.drive(owner))
}

export function useRotationDrives(session: Drives): ReadonlyMap<string, RotationDrive> {
  const driver = session.rotationDriver
  return useSyncExternalStore(driver.subscribe, driver.getSnapshot)
}
