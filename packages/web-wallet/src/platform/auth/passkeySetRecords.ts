import type { BackupRotationRecord } from "@obsidion/front-core"
import type { RecoveryMetadata } from "@obsidion/sdk"
import type { StoredRecoveryMetadata } from "./WebPasskeyIdentityMap"

const hex0x = (hex: string) => (hex.startsWith("0x") ? hex : `0x${hex}`)

/**
 * The identity records of a two-key account: the root's, carrying over its one-key record's fields
 * but never a `backup`, and the backup's, with the envelope that opens the wallet sealed for
 * `owner`. Both name the set and its address.
 */
export function passkeySetRecords(input: {
  root: { credentialId: string; pubkeyHex: string }
  /** The root's record for the one-key account. */
  rootRecord: RecoveryMetadata | undefined
  backup: BackupRotationRecord["backup"] & { envelopeHex: string }
  /** The L1 account the envelope is sealed for. */
  owner: string
  address: string
  set: readonly string[]
}): StoredRecoveryMetadata[] {
  const { root, rootRecord, backup, owner, address, set } = input
  const { backup: _, ...carried } = rootRecord ?? {}
  return [
    {
      ...carried,
      credentialId: root.credentialId,
      l2Address: address,
      pubkey: rootRecord?.pubkey ?? root.pubkeyHex,
      isMskRoot: true,
      passkeySet: set,
    },
    {
      credentialId: backup.credentialId,
      l2Address: address,
      pubkey: backup.pubkeyHex,
      isMskRoot: false,
      backup: { account: owner, envelope: hex0x(backup.envelopeHex) },
      passkeySet: set,
      prfSlot: backup.prfSlot,
      ...(backup.prfAaguid ? { prfAaguid: backup.prfAaguid } : {}),
      authenticatorType: backup.securityKey ? "security-key" : "platform",
      ...(backup.securityKey ? { securityKey: true } : {}),
      ...(backup.transports ? { transports: backup.transports } : {}),
      userHandle: backup.userHandle,
    },
  ]
}
