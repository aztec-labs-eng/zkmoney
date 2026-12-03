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
  recoveryEntryFromHex,
  type AccountRecord,
  type PasskeyFacts,
  type PersistedRotation,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { LEDGER_AAGUIDS, ZERO_AAGUID } from "@obsidion/core/constants"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"
import { type Address, type Hex, hexToBytes, pad } from "viem"
import { composeWireNameHash } from "../../core/services/wireDomain"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { credentialIdToMetadata } from "../../oxide/oxideWebAuthn"
import type { BackupRotationRecord } from "../backup/backupRotations"
import type { Page } from "../page/page"
import type { ReadonlyStore } from "../store/store"
import type { PendingRegistrationRecord } from "../registration/registrationRecord"

/** The master secret's bytes, which the account record's tag and key derive from. */
export const recoverySecret = (masterSecret: FieldLike): Uint8Array =>
  hexToBytes(pad(masterSecret.toString() as Hex, { size: 32 }))

/**
 * A snapshot's sequence: the account nonce its key set takes effect at, then the time it was built.
 * A registration installs its keys before the account's first operation, at nonce 0. A rotation runs
 * only on a registered account, so its set outranks every registration snapshot even when its
 * device's clock runs behind, and two rotations order by the nonces the chain gave them.
 */
const snapshotSequence = (nonce: bigint, builtAt: number): bigint =>
  (nonce << 64n) | BigInt(builtAt)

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

/** Where the device's record of the passkey holding `key` says it lives, as its creation reported. */
export function devicePasskeyFacts(
  page: Pick<Page, "platform">,
  device: ReadonlyStore<{ passkeyMap: string | null }>,
  { qx, qy }: AuthKeyEntry["key"],
): PasskeyFacts | undefined {
  const record = page.platform.identityMap.authenticatorFor(
    device.get().passkeyMap,
    `${qx.slice(2)}${qy.slice(2)}`,
  )
  if (!record) return undefined
  return {
    ...(record.prfAaguid && { aaguid: record.prfAaguid }),
    securityKey: record.securityKey === true,
    ...(record.backupEligible !== undefined && { backupEligible: record.backupEligible }),
  }
}

/**
 * The entries for a registration `record` whose broadcast installs `keys`. The record's start
 * orders its snapshots: a rebuild of the same registration writes an equal one, and the later write
 * wins. Its terms go with it, so a restored sign-up quotes what it was signed on: the hold's end, the
 * signed schedule when it priced the committed fee, and the link that funds the deposit. Each key
 * carries where its passkey lives, as `facts` reads the device's record of it.
 */
export function registrationRecoveryEntries(input: {
  masterSecret: FieldLike
  record: Pick<
    PendingRegistrationRecord,
    | "tag"
    | "nameHash"
    | "fee"
    | "credentialId"
    | "nonDiscoverable"
    | "backup"
    | "startTime"
    | "terms"
  >
  env: Pick<AccountRecord, "factory" | "rollupVersion">
  keys: readonly AuthKeyEntry[]
  facts: (key: AuthKeyEntry["key"]) => PasskeyFacts | undefined
  /** The shared secret salt the record's deposit address was derived under. */
  salt: Hex
}): Promise<RecoveryEntry[]> {
  const { record, env } = input
  const { terms } = record
  const signed =
    terms?.fee !== undefined &&
    terms.minDeposit !== undefined &&
    BigInt(terms.fee) === BigInt(record.fee)
      ? { minDeposit: BigInt(terms.minDeposit), reduced: terms.feeWaived === true }
      : undefined
  return accountRecoveryEntries({
    masterSecret: input.masterSecret,
    record: {
      sequence: snapshotSequence(0n, record.startTime),
      rollupVersion: env.rollupVersion,
      factory: env.factory,
      tag: record.tag,
      fee: BigInt(record.fee),
      salt: input.salt,
      keys: input.keys.map((entry) => {
        const facts = input.facts(entry.key)
        return facts ? { ...entry, facts } : entry
      }),
      ...(terms && {
        terms: {
          deadline: terms.deadline,
          ...(signed && { signed }),
          ...(terms.paylinkFunded &&
            terms.paylinkId && {
              paylink: { id: terms.paylinkId, deposit: terms.paylinkDeposit === true },
            }),
        },
      }),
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
 * authenticator stores nothing. Without a `tag` only the pointer is written. The nonce the rotation
 * moves the account to orders its snapshot after the registration's and every earlier rotation's.
 * The backup's key carries where it lives as its creation reported it, and each earlier key as
 * `facts` reads the device's record of it.
 */
export async function rotationRecoveryEntries(input: {
  masterSecret: FieldLike
  record: Pick<BackupRotationRecord, "createdAt" | "backup">
  rotation: Pick<PersistedRotation, "intent" | "nonce" | "expectedKeys" | "add">
  env: { factory: Address; ensDomain: string }
  facts: (key: AuthKeyEntry["key"]) => PasskeyFacts | undefined
  tag?: string
}): Promise<RecoveryEntry[]> {
  const { record, rotation, env, tag } = input
  const pointer = record.backup.pointer
  if (!tag) return pointer ? [recoveryEntryFromHex(pointer)] : []
  return accountRecoveryEntries({
    masterSecret: input.masterSecret,
    record: {
      sequence: snapshotSequence(rotation.nonce + 1n, record.createdAt),
      rollupVersion: rotation.intent.rollupVersion,
      factory: env.factory,
      tag,
      fee: 0n,
      keys: [
        ...rotation.expectedKeys.map((entry) => {
          const facts = input.facts(entry.key)
          return facts ? { ...entry, facts } : entry
        }),
        {
          ...backupKeyEntry(rotation.add),
          facts: {
            ...(record.backup.prfAaguid && { aaguid: record.backup.prfAaguid }),
            securityKey: record.backup.securityKey,
            ...(record.backup.backupEligible !== undefined && {
              backupEligible: record.backup.backupEligible,
            }),
          },
        },
      ],
    },
    nameHash: composeWireNameHash(tag, env.ensDomain),
    ...(pointer && { pointer }),
    listed: storesNothing(record.backup) ? [rotation.add.credentialId] : [],
  })
}

/**
 * Whether the backup's authenticator may store nothing. A record an older build saved carries no
 * flag, and then, as the identity map's migration reads it, a Ledger may, and so may a security key
 * or a passkey that can't sync whose browser withheld the provider id. Remove the fallback with
 * that migration.
 */
const storesNothing = ({
  nonDiscoverable,
  prfAaguid,
  securityKey,
  backupEligible,
}: BackupRotationRecord["backup"]): boolean => {
  if (nonDiscoverable === true) return true
  if (prfAaguid === undefined || prfAaguid === ZERO_AAGUID)
    return securityKey || backupEligible === false
  return LEDGER_AAGUIDS.includes(prfAaguid.toLowerCase())
}
