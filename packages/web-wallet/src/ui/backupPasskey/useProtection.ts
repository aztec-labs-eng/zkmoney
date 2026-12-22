import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { providerNameFor } from "@obsidion/passkey-web"
import {
  selectProtection,
  selectSecondKey,
  type Protection,
} from "@obsidion/wallet-features/backupPasskey/protection"
import { useAccountKeys } from "@obsidion/wallet-features/flows/backupPasskey/useAccountKeys"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"

const sessionRecord = ({ credentialId, passkeyMap }: DeviceState) =>
  credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined

export const sessionAaguid = (device: DeviceState): string | undefined =>
  sessionRecord(device)?.prfAaguid

const sessionManager = (device: DeviceState) => providerNameFor(sessionAaguid(device))

export function useProtection(passkeys?: number): Protection | undefined {
  const session = useSession()
  const record = useStore(session.device, sessionRecord)
  const manager = useStore(session.device, sessionManager)
  const keys = useAccountKeys(session)
  const secondKey = useStore((passkeys === undefined && keys) || UNREAD, selectSecondKey)
  return selectProtection(
    record,
    { ...(passkeys !== undefined && { passkeys }), secondKey },
    manager,
  )
}
