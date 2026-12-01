/**
 * The recovery entries a transaction writes when it changes what L1 will hold, so a cleared browser
 * can get back in before the sweep: the account record, sealed under the master secret; a backup's
 * pointer, sealed under its PRF output when it was made; and, when a passkey's authenticator stores
 * nothing, the tag's credential list.
 */
import {
  accountRecordEntries,
  backupKeyEntry,
  credentialListEntries,
  readAccountRecord,
  readBackupPointer,
  readCredentialList,
  recoveryEntryFromHex,
  type AccountRecord,
  type BackupPointer,
  type ContractClasses,
  type ObsidionWallet,
  type PersistedRotation,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { type Address, type Hex, hexToBytes, pad } from "viem"
import { composeWireNameHash } from "../core/services/wireDomain"
import type { BackupRotationRecord } from "../engine/backup/backupRotations"
import type { PendingRegistrationRecord } from "../engine/registration/registrationRecord"
import type { RecordRead } from "../engine/registration/recoveryProbes"
import type { FieldLike } from "./oxideAccountKeys"
import type { OxideRegistrationEnv } from "./oxideRegistration"
import { credentialIdToMetadata, metadataToCredentialId } from "./oxideWebAuthn"

/** The master secret's bytes, which the account record's tag and key derive from. */
export const recoverySecret = (masterSecret: FieldLike): Uint8Array =>
  hexToBytes(pad(masterSecret.toString() as Hex, { size: 32 }))

/** What a sign-in reads of the recovery entries under its master key candidates. */
export interface RecoveryReads {
  /** Read once per key: the key settle and the anchors ask the same record. */
  record: RecordRead
  /** The backup pointer sealed under a passkey's own candidate. */
  pointer(candidate: FieldLike): Promise<BackupPointer | undefined>
  /** The credential ids the credential list under a tag's `nameHash` names, oldest first. */
  credentials(nameHash: Hex): Promise<string[]>
}

/** The recovery entries over `wallet`'s node, whose tags silo under `classes`' noticeboard. */
export function createRecoveryReads(
  wallet: Pick<ObsidionWallet, "node">,
  classes: ContractClasses,
): RecoveryReads {
  const records = new Map<string, Promise<AccountRecord | undefined>>()
  return {
    record: (msk) => {
      const key = msk.toString()
      const read = records.get(key) ?? readAccountRecord(wallet.node, classes, recoverySecret(msk))
      records.set(key, read)
      return read
    },
    pointer: (candidate) => readBackupPointer(wallet.node, classes, recoverySecret(candidate)),
    credentials: async (nameHash) =>
      (await readCredentialList(wallet.node, classes, nameHash))
        .filter((id) => id.length > 2)
        .map(metadataToCredentialId),
  }
}

/**
 * The account record as a snapshot, then the backup's stored `pointer`, then the credential list
 * for `nameHash` when `listed` names a raw credential id.
 */
export async function accountRecoveryEntries(input: {
  masterSecret: FieldLike
  record: AccountRecord
  nameHash: Hex
  pointer?: Hex
  listed: readonly Hex[]
}): Promise<RecoveryEntry[]> {
  return [
    ...(await accountRecordEntries(recoverySecret(input.masterSecret), input.record)),
    ...(input.pointer ? [recoveryEntryFromHex(input.pointer)] : []),
    ...(input.listed.length > 0 ? await credentialListEntries(input.nameHash, input.listed) : []),
  ]
}

/**
 * The entries for a registration `record` whose broadcast installs `keys`. The record's start
 * orders its snapshots: a rebuild of the same registration writes an equal one, and the later write
 * wins.
 */
export function registrationRecoveryEntries(input: {
  masterSecret: FieldLike
  record: Pick<
    PendingRegistrationRecord,
    "tag" | "nameHash" | "fee" | "credentialId" | "nonDiscoverable" | "backup" | "startTime"
  >
  env: Pick<OxideRegistrationEnv, "factory" | "rollupVersion">
  keys: Readonly<AccountRecord["keys"]>
  /** The shared secret salt the record's deposit address was derived under. */
  salt: Hex
}): Promise<RecoveryEntry[]> {
  const { record, env } = input
  return accountRecoveryEntries({
    masterSecret: input.masterSecret,
    record: {
      sequence: BigInt(record.startTime),
      rollupVersion: env.rollupVersion,
      factory: env.factory,
      tag: record.tag,
      fee: BigInt(record.fee),
      salt: input.salt,
      keys: [...input.keys],
    },
    nameHash: record.nameHash as Hex,
    ...(record.backup?.pointer && { pointer: record.backup.pointer }),
    listed: [
      ...(record.nonDiscoverable && record.credentialId
        ? [credentialIdToMetadata(record.credentialId)]
        : []),
      ...(record.backup?.nonDiscoverable ? [record.backup.credentialId] : []),
    ],
  })
}

/**
 * The entries a backup rotation's broadcast writes: the account record with the two-key set and no
 * pending registration, the backup's pointer, and the tag's credential list when the backup's
 * authenticator stores nothing. Without a `tag` only the pointer is written. The rotation's start
 * orders its snapshot after the registration's.
 */
export async function rotationRecoveryEntries(input: {
  masterSecret: FieldLike
  record: Pick<BackupRotationRecord, "createdAt" | "backup">
  rotation: Pick<PersistedRotation, "intent" | "expectedKeys" | "add">
  env: { factory: Address; ensDomain: string }
  tag?: string
}): Promise<RecoveryEntry[]> {
  const { record, rotation, env, tag } = input
  const pointer = record.backup.pointer
  if (!tag) return pointer ? [recoveryEntryFromHex(pointer)] : []
  return accountRecoveryEntries({
    masterSecret: input.masterSecret,
    record: {
      sequence: BigInt(record.createdAt),
      rollupVersion: rotation.intent.rollupVersion,
      factory: env.factory,
      tag,
      fee: 0n,
      keys: [...rotation.expectedKeys, backupKeyEntry(rotation.add)],
    },
    nameHash: composeWireNameHash(tag, env.ensDomain),
    ...(pointer && { pointer }),
    listed: record.backup.nonDiscoverable ? [rotation.add.credentialId] : [],
  })
}
