import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { selectProtection, selectSecondKey, type Protection } from "./protection"
import { useAccountKeys } from "./useAccountKeys"

/** The session passkey's record. At module scope, so the store's cache parses the map once per change. */
const sessionRecord = ({ credentialId, passkeyMap }: DeviceState) =>
  credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined

/**
 * The session account's protection; `passkeys` is the chain's count where the caller read it.
 * Without it, this reads the account's keys off the chain while it shows.
 */
export function useProtection(passkeys?: number): Protection | undefined {
  const { device } = useSession()
  const record = useStore(device, sessionRecord)
  const keys = useAccountKeys()
  const secondKey = useStore((passkeys === undefined && keys) || UNREAD, selectSecondKey)
  return selectProtection(record, { ...(passkeys !== undefined && { passkeys }), secondKey })
}
