import {
  balanceMoving,
  rerootPending,
  rotationView,
  savedRotations,
  type BackupRotationState,
  type SavedRotations,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

type Rotations = Pick<Session, "backupRotations">

export const useBackupRotations = (session: Rotations): SavedRotations =>
  useStore(rotationView(session), savedRotations)

export function useBackupRotation(session: Rotations, owner?: string): BackupRotationState {
  const current = useBackupRotations(session)
  if (typeof current === "string") return current
  if (owner === undefined) return current[0] ?? null
  const key = owner.toLowerCase()
  return current.find((record) => record.owner.toLowerCase() === key) ?? null
}

export function useRerootPending(
  session: Rotations,
  address: string | undefined,
): boolean | undefined {
  const current = useBackupRotations(session)
  return typeof current === "string" ? undefined : rerootPending(current, address)
}

export function useBalanceMoving(session: Rotations, address: string | undefined): boolean {
  const current = useBackupRotations(session)
  return typeof current !== "string" && balanceMoving(current, address)
}
