import { useStore } from "@obsidion/front-core"
import { protectionLevel, providerNameFor, type ProtectionLevel } from "@obsidion/passkey-web"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { recordProtection } from "./protection"

export type Protection = {
  level: ProtectionLevel
  passkeys: number
  /** The session passkey's manager, where this browser recorded it. */
  manager?: string
  /** The session passkey is on a security key. */
  securityKey: boolean
}

/** The session passkey's record. At module scope, so the store's cache parses the map once per change. */
const sessionRecord = ({ credentialId, passkeyMap }: DeviceState) =>
  credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined

/**
 * The session account's protection, from this browser's record of its passkey; `passkeys` is the
 * chain's count where the caller read it. Undefined while neither tells.
 */
export function useProtection(passkeys?: number): Protection | undefined {
  const { device, page } = useSession()
  const record = useStore(device, sessionRecord)
  const onChain = useStore(page.backupOnChain)
  const facts = record && recordProtection(record)
  const count = passkeys ?? (facts && (onChain ? Math.max(2, facts.passkeys) : facts.passkeys))
  if (count === undefined || (!facts && count < 2)) return undefined
  const manager = providerNameFor(record?.prfAaguid)
  return {
    level: protectionLevel({ passkeys: count, deviceBound: facts?.deviceBound ?? false }),
    passkeys: count,
    ...(manager && { manager }),
    securityKey: record?.securityKey === true,
  }
}
