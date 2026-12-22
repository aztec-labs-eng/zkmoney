import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  pubkeyToR1KeyArg,
  recoverySecret,
  sealMasterKey,
  type BackupRotationRecord,
  type BackupRotations,
  type PasskeyPolicy,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { WalletError } from "@obsidion/core/errors"
import type { UpgradeStatus } from "../../migration/upgradeState"
import {
  deriveMskFromPrfOutput,
  recoveryEntryToHex,
  type backupPointerEntry,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { bytesToHex, type Address } from "viem"
import type { BackupFlowDeps } from "./backupFlowDeps"
import type { BackupAddChoice } from "../identity/backupPasskeyTerms"

export interface BackupAddDeps {
  owner: Address
  masterKey: () => Uint8Array
  create<T>(save: (creation: BackupKeyCreation) => Promise<T>, signal?: AbortSignal): Promise<T>
  passkey: Pick<PasskeyPolicy, "base64Url">
  store: BackupRotations
  upgradeUnfinished(): boolean
  seal: typeof sealMasterKey
  sealPointer: typeof backupPointerEntry
  now: () => number
  attemptId?: () => string
}

export interface BackupPasskeyDeps {
  add(input: {
    session: Session
    owner: Address
    choice?: BackupAddChoice
    attempt?: number
    upgrade: Pick<ReadonlyStore<UpgradeStatus>, "get">
  }): Promise<BackupAddDeps>
  flow(input: { session: Session; owner: Address }): Promise<BackupFlowDeps>
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    backupPasskeyDeps: BackupPasskeyDeps
  }
}

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

export function startBackupAdd(
  deps: BackupAddDeps,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  if (deps.upgradeUnfinished())
    return Promise.reject(new WalletError("backupPasskey.upgradeUnfinished"))
  return deps.create(async (creation) => {
    try {
      return await saveCreated(deps, creation, signal)
    } catch (err) {
      throw new WalletError("backupPasskey.passkeyLeftover", undefined, { cause: err })
    }
  }, signal)
}

export async function sealBackup(
  creation: BackupKeyCreation,
  deps: Pick<BackupAddDeps, "owner" | "masterKey" | "passkey" | "seal" | "sealPointer">,
): Promise<BackupRotationRecord["backup"] & { envelopeHex: string }> {
  const { created } = creation
  let masterKey: Uint8Array | undefined
  let envelope: Uint8Array
  let pointer: RecoveryEntry
  try {
    masterKey = deps.masterKey()
    envelope = await deps.seal({
      masterKey,
      prfOutput: creation.prfOutput,
      slot: creation.slot,
      account: deps.owner,
      credentialId: created.credentialId,
    })
    const candidate = recoverySecret(deriveMskFromPrfOutput(creation.prfOutput))
    pointer = await deps.sealPointer(candidate, {
      key: pubkeyToR1KeyArg(toHex(created.pubkey)),
      account: deps.owner,
      envelope: bytesToHex(envelope),
    })
  } finally {
    creation.prfOutput.fill(0)
    masterKey?.fill(0)
  }
  return {
    credentialId: created.credentialId,
    pubkeyHex: toHex(created.pubkey),
    envelopeHex: toHex(envelope),
    pointer: recoveryEntryToHex(pointer),
    userHandle: deps.passkey.base64Url(created.userHandle),
    prfSlot: creation.slot,
    prfAaguid: created.aaguid,
    securityKey: creation.securityKey,
    ...(created.backupEligible !== undefined && { backupEligible: created.backupEligible }),
    transports: created.transports,
    ...(creation.nonDiscoverable && { nonDiscoverable: true }),
  }
}

async function saveCreated(
  deps: BackupAddDeps,
  creation: BackupKeyCreation,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  const backup = await sealBackup(creation, deps)
  const at = deps.now()
  const record: BackupRotationRecord = {
    owner: deps.owner,
    attemptId: deps.attemptId?.() ?? crypto.randomUUID(),
    phase: "created",
    backup,
    fundings: [],
    createdAt: at,
    updatedAt: at,
  }
  signal?.throwIfAborted()
  const { applied } = await deps.store.apply(deps.owner, { type: "created", record })
  if (!applied)
    throw new WalletError("backupPasskey.attemptPending", "an attempt is already pending")
  if (signal?.aborted) {
    const abandoned = { type: "abandoned", attemptId: record.attemptId, at: deps.now() } as const
    await deps.store.apply(deps.owner, abandoned)
    signal.throwIfAborted()
  }
  return record
}
