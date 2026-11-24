import {
  balanceMoving,
  rerootPending,
  rotationView,
  savedRotations,
  type BackupRotationState,
  type SavedRotations,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

/** Every rotation record of the account, kept current, whatever the settings flag says. */
export const useBackupRotations = (): SavedRotations =>
  useStore(rotationView(useSession()), savedRotations)

/**
 * The pending rotation, if any: null once a read found none, `loading` before the first read lands
 * and `unreadable` once the saved records could not be read; no add may start in either. With
 * `owner` only that L1 account's record counts; without it any account's does, for a surface that
 * has not read the account yet.
 */
export function useBackupRotation(owner?: string): BackupRotationState {
  const current = useBackupRotations()
  if (typeof current === "string") return current
  if (owner === undefined) return current[0] ?? null
  const key = owner.toLowerCase()
  return current.find((record) => record.owner.toLowerCase() === key) ?? null
}

/** {@link rerootPending} over the account's records; undefined while they are not read, or unreadable. */
export function useRerootPending(address: string | undefined): boolean | undefined {
  const current = useBackupRotations()
  return typeof current === "string" ? undefined : rerootPending(current, address)
}

/**
 * {@link balanceMoving} over the account's records. Records not read yet, or unreadable, pause
 * nothing: sends are never blocked on storage the wallet cannot read, and no rotation runs over it.
 */
export function useBalanceMoving(address: string | undefined): boolean {
  const current = useBackupRotations()
  return typeof current !== "string" && balanceMoving(current, address)
}
