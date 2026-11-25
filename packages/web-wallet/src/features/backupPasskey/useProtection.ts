import { useStore } from "@obsidion/front-core/react"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { selectProtection, type Protection } from "./protection"

/** The session passkey's record. At module scope, so the store's cache parses the map once per change. */
const sessionRecord = ({ credentialId, passkeyMap }: DeviceState) =>
  credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined

/** The session account's protection; `passkeys` is the chain's count where the caller read it. */
export function useProtection(passkeys?: number): Protection | undefined {
  const { device, page } = useSession()
  const record = useStore(device, sessionRecord)
  const secondKey = useStore(page.backupOnChain)
  return selectProtection(record, { ...(passkeys !== undefined && { passkeys }), secondKey })
}
