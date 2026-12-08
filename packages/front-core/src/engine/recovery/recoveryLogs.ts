/**
 * The recovery entries a sign-in reads before the sweep: what the chain holds under each entry's
 * tag, cached by that tag, and opened by the caller under the key it derived. A cache key never
 * holds the secret the tag derives from.
 */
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

/** The sealed payloads under one entry's tag, oldest first. */
export type RecoveryLogs = Query<[kind: RecoveryEntryKind, tag: Fr], Fr[][]>

/**
 * How long a read stands. The key settle and the anchors of one sign-in ask the same record, and a
 * later sign-in on the page reads again, since a broadcast may have landed since.
 */
const RECOVERY_LOGS_STALE_MS = 30_000

/** The recovery logs over the page's node, whose tags silo under the contract service's noticeboard. */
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

/** The account record sealed under `masterSecret`, or undefined when none opens. */
export async function recordUnder(
  logs: RecoveryLogs,
  masterSecret: FieldLike,
  signal?: AbortSignal,
): Promise<AccountRecord | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(masterSecret))
  return openAccountRecord(key, await logs(key.kind, key.tag).read(signal))
}

/** The backup pointer sealed under a passkey's own `candidate`, or undefined when none opens. */
export async function pointerUnder(
  logs: RecoveryLogs,
  candidate: FieldLike,
  signal?: AbortSignal,
): Promise<BackupPointer | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.BackupPointer, recoverySecret(candidate))
  return openBackupPointer(key, await logs(key.kind, key.tag).read(signal))
}

/** The credential ids the credential list under a tag's `nameHash` names, oldest first. */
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
