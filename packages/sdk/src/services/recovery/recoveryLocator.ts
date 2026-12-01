// Where the recovery entries live: logs of the never-deployed RecoveryLocator, found by tags siloed
// under every class the locator has had here. See recoveryEntries.ts for what they hold.

import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { LogCursor, SiloedTag, type LogResult } from "@aztec-labs/stdlib/logs"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  registerContractInPXE,
} from "@obsidion/contracts"
import { type Hex, hexToBytes } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { escrowInstancesForClasses } from "../paylink/escrow/paylinkEscrow.js"
import {
  type AccountRecord,
  assembleAccountRecords,
  type BackupPointer,
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  openRecoveryPayload,
  type RecoveryEntry,
  RecoveryEntryKind,
  type RecoveryKey,
  recoveryKey,
  RECOVERY_LOG_FIELDS,
} from "./recoveryEntries.js"

/** `announce_entries` takes this many entries at most (the contract's `MAX_ENTRIES`). */
export const RECOVERY_ENTRIES_PER_CALL = 4

/** The most credential ids a reader takes from the list, oldest first. */
export const MAX_LISTED_CREDENTIAL_IDS = 8

/** Pages of a tag's logs a record or pointer read walks, oldest first, before it stops. */
const MAX_PAGES = 4
/** Logs per tag per page: the node's `MAX_LOGS_PER_TAG`. */
const PAGE_SIZE = 20

/** The locator's classes here and their artifacts. */
export type RecoveryLocatorClasses = Pick<
  ContractService,
  "getArtifactForClass" | "getKnownClassIds"
>

/** Those, plus the class the deployment announces under. */
export type RecoveryAnnouncer = RecoveryLocatorClasses &
  Pick<ContractService, "getConfiguredClassId">

/** Salt 0, no initializer, no keys: the locator's address is a function of its class. */
function locatorInstance(artifact: ContractArtifact): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, { salt: new Fr(0n) })
}

/** The bundled class alone, for a reader with no contract service, such as a signed-out browser. */
export const bundledRecoveryLocator: RecoveryLocatorClasses = {
  getArtifactForClass: () => getHardcodedArtifact(DEFAULT_CONTRACTS.recoveryLocator),
  getKnownClassIds: async () => {
    const instance = await locatorInstance(
      await getHardcodedArtifact(DEFAULT_CONTRACTS.recoveryLocator),
    )
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
}

/** The locator's address under every class it has had here, the bundled one first. */
export async function recoveryLocatorAddresses(
  contractService: RecoveryLocatorClasses,
): Promise<AztecAddress[]> {
  const classIds = await contractService.getKnownClassIds(DEFAULT_CONTRACTS.recoveryLocator)
  const bundled = await contractService.getArtifactForClass(
    classIds[0]!,
    DEFAULT_CONTRACTS.recoveryLocator,
  )
  const instances = await escrowInstancesForClasses(await locatorInstance(bundled), classIds)
  return instances.map((instance) => instance.address)
}

/**
 * The class new entries announce under: the deployment's when its profile states one, else the
 * bundled class, which every reader of this build also searches.
 */
async function announceClassId(contractService: RecoveryAnnouncer): Promise<string> {
  let served: string | undefined
  try {
    served = contractService.getConfiguredClassId(DEFAULT_CONTRACTS.recoveryLocator)
  } catch {
    // The profile states no locator: the bundled class still reaches every reader.
  }
  return served ?? (await contractService.getKnownClassIds(DEFAULT_CONTRACTS.recoveryLocator))[0]!
}

/**
 * The `announce_entries` calls that publish `entries`, with the locator registered in the PXE:
 * one call per {@link RECOVERY_ENTRIES_PER_CALL} entries, so every write a transaction carries
 * usually takes one call.
 */
export async function recoveryAnnounceInteractions(
  wallet: ObsidionWallet,
  contractService: RecoveryAnnouncer,
  entries: readonly RecoveryEntry[],
): Promise<ContractFunctionInteraction[]> {
  if (entries.length === 0) return []
  const classId = await announceClassId(contractService)
  const artifact = await contractService.getArtifactForClass(
    classId,
    DEFAULT_CONTRACTS.recoveryLocator,
  )
  const instance = await locatorInstance(artifact)
  await registerContractInPXE(wallet.pxe, instance, artifact)
  const locator = Contract.at(instance.address, artifact, wallet)
  const calls: ContractFunctionInteraction[] = []
  for (let start = 0; start < entries.length; start += RECOVERY_ENTRIES_PER_CALL) {
    const batch = entries.slice(start, start + RECOVERY_ENTRIES_PER_CALL)
    const padded = Array.from({ length: RECOVERY_ENTRIES_PER_CALL }, (_, i) => batch[i])
    calls.push(
      locator.methods.announce_entries!(
        padded.map((entry) => entry?.tag ?? Fr.ZERO),
        padded.map(
          (entry) => entry?.payload ?? Array.from({ length: RECOVERY_LOG_FIELDS }, () => Fr.ZERO),
        ),
        batch.length,
      ),
    )
  }
  return calls
}

type LogReader = Pick<AztecNode, "getPrivateLogsByTags">

const logOrder = (a: LogResult, b: LogResult): number =>
  Number(a.blockNumber) - Number(b.blockNumber) ||
  a.txIndexWithinBlock - b.txIndexWithinBlock ||
  a.logIndexWithinTx - b.logIndexWithinTx

/**
 * Every log under `key`'s tag at each locator address, oldest first: up to `pages` pages per
 * address, each at most the node's page size.
 */
async function logsUnder(
  node: LogReader,
  contractService: RecoveryLocatorClasses,
  key: RecoveryKey,
  pages: number,
): Promise<LogResult[]> {
  const tags = await Promise.all(
    (
      await recoveryLocatorAddresses(contractService)
    ).map(
      async (address) => new SiloedTag(await computeSiloedPrivateLogFirstField(address, key.tag)),
    ),
  )
  const found: LogResult[] = []
  let queries = tags.map((tag) => ({ tag, afterLog: undefined as LogCursor | undefined }))
  for (let page = 0; page < pages && queries.length > 0; page++) {
    const results = await node.getPrivateLogsByTags({ tags: queries, limitPerTag: PAGE_SIZE })
    found.push(...results.flat())
    queries = queries.flatMap((query, i) => {
      const logs = results[i]!
      return logs.length === PAGE_SIZE
        ? [{ tag: query.tag, afterLog: LogCursor.fromLog(logs.at(-1)!) }]
        : []
    })
  }
  return found.sort(logOrder)
}

/** The payloads under `key` that open, oldest first. */
async function openedUnder(
  node: LogReader,
  contractService: RecoveryLocatorClasses,
  key: RecoveryKey,
  pages: number,
): Promise<Uint8Array[]> {
  const logs = await logsUnder(node, contractService, key, pages)
  return logs.flatMap((log) => {
    const data = openRecoveryPayload(key, log.logData.slice(1))
    return data ? [data] : []
  })
}

/** The newest whole account record the master secret's holder wrote, or undefined for none. */
export async function readAccountRecord(
  node: LogReader,
  contractService: RecoveryLocatorClasses,
  masterSecret: Uint8Array,
): Promise<AccountRecord | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, masterSecret)
  const chunks = (await openedUnder(node, contractService, key, MAX_PAGES)).flatMap((data) => {
    const chunk = decodeRecordChunk(data)
    return chunk ? [chunk] : []
  })
  return newestRecord(assembleAccountRecords(chunks))
}

/** The highest sequence wins; among equals, the one completed last. */
export function newestRecord(records: readonly AccountRecord[]): AccountRecord | undefined {
  return records.reduce<AccountRecord | undefined>(
    (best, record) => (best && best.sequence > record.sequence ? best : record),
    undefined,
  )
}

/** The newest pointer the backup passkey with this PRF output has, or undefined for none. */
export async function readBackupPointer(
  node: LogReader,
  contractService: RecoveryLocatorClasses,
  prfOutput: Uint8Array,
): Promise<BackupPointer | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.BackupPointer, prfOutput)
  const pointers = (await openedUnder(node, contractService, key, MAX_PAGES)).flatMap((data) => {
    const pointer = decodeBackupPointer(data)
    return pointer ? [pointer] : []
  })
  return pointers.at(-1)
}

/**
 * The credential ids listed for the tag with this name hash, oldest first and at most
 * {@link MAX_LISTED_CREDENTIAL_IDS}. Anyone who knows the tag can list an id, so the oldest win: a
 * later junk id costs a failed match, never a listed id.
 */
export async function readCredentialList(
  node: LogReader,
  contractService: RecoveryLocatorClasses,
  nameHash: Hex,
): Promise<Hex[]> {
  const key = await recoveryKey(RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
  const ids = new Set<Hex>()
  for (const data of await openedUnder(node, contractService, key, 1)) {
    for (const id of decodeCredentialList(data) ?? []) ids.add(id.toLowerCase() as Hex)
  }
  return [...ids].slice(0, MAX_LISTED_CREDENTIAL_IDS)
}
