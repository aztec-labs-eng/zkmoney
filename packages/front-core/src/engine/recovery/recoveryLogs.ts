import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  openAccountRecord,
  openBackupPointer,
  openCredentialList,
  recoveryKey,
  recoveryPayloads,
  RecoveryEntryKind,
  type AccountRecord,
  type BackupPointer,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { type Hex, hexToBytes } from "viem"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { metadataToCredentialId } from "../../oxide/oxideWebAuthn"
import type { Query, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { recoverySecret } from "./accountRecovery"

export type RecoveryLogs = Query<[kind: RecoveryEntryKind, tag: Fr], Fr[][]>

const RECOVERY_LOGS_STALE_MS = 30_000

export function recoveryLogs(
  query: QueryFactory,
  wallet: Service<ObsidionWallet>,
  contractService: Service<ContractService>,
): RecoveryLogs {
  const needs = { wallet, contractService }
  return query<[kind: RecoveryEntryKind, tag: Fr], Fr[][], typeof needs>("recoveryLogs", {
    needs,
    load: (kind, tag, _signal, { wallet, contractService }) =>
      recoveryPayloads(wallet.node, contractService, { kind, tag }),
    stale: RECOVERY_LOGS_STALE_MS,
  })
}

export async function recordUnder(
  logs: RecoveryLogs,
  masterSecret: FieldLike,
  signal?: AbortSignal,
): Promise<AccountRecord | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(masterSecret))
  return openAccountRecord(key, await logs(key.kind, key.tag).read(signal))
}

export async function pointerUnder(
  logs: RecoveryLogs,
  candidate: FieldLike,
  signal?: AbortSignal,
): Promise<BackupPointer | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.BackupPointer, recoverySecret(candidate))
  return openBackupPointer(key, await logs(key.kind, key.tag).read(signal))
}

export async function credentialsListedUnder(
  logs: RecoveryLogs,
  nameHash: Hex,
  signal?: AbortSignal,
): Promise<string[]> {
  const key = await recoveryKey(RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
  return openCredentialList(key, await logs(key.kind, key.tag).read(signal))
    .filter((id) => id.length > 2)
    .map(metadataToCredentialId)
}
