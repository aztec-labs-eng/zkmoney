/**
 * SIPA resolver-operator discovery — the L1 `AccountMetadataRegistry` reads that locate
 * the Labs operator's L2 broadcast account. The env manifest names the operator's L1 owner but not
 * that account; the on-chain `ResolverOperator` record is the only source of it. The caller
 * feeds `l2Address` to `pxe.registerSender`
 * so the PXE can discover the operator's broadcast SIPA notes.
 *
 * The registry keeps no operator enumeration, so the records come from the
 * `ResolverOperatorUpdated` history. `setResolverOperator` is the only writer and emits the whole
 * entry, and nothing deletes one, so an operator's last event is its current record.
 *
 * A registry that holds shared secret commitments emits each operator's public key beside its entry.
 * A registry from before them emits the operator's secp256k1 key inside the entry instead, and the
 * historical reads take both schemas.
 *
 * Lives in sdk because these are contract reads; front-core never originates
 * a contract call.
 */

import { type Address, type Hex, type PublicClient, parseAbi, sha256 } from "viem"
import {
  getUserRecord,
  hasUserRecord,
  readResolverOperator,
  type ResolverOperatorArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { chainOrder, readBlockRange } from "@obsidion/l1-contracts/block_range.js"
import { readResolverOperatorHistory } from "@obsidion/l1-contracts/resolver_operator_history.js"
import type { SipaK1Point } from "./sipaStealth.js"

/** An operator's entry, as every schema of the registry records it. */
export interface SipaResolverOperatorEntry {
  /** The operator's L1 record-owner EOA (the `setResolverOperator` caller). */
  owner: Address
  /** The L2 account the operator broadcasts SIPA notes from — the `registerSender` target. */
  l2Address: Hex
  /** The operator's CCIP gateway URL template. */
  url: string
  /** The ForwardingTable the operator's SIPAs commit to. */
  forwardingTable: Address
}

/** An operator's entry on a registry that holds shared secret commitments, with the key its event carries. */
export interface SipaResolverOperatorRecord extends SipaResolverOperatorEntry {
  /**
   * The MLKEM1024-P384 key an account seals its resolver shared secret to. Its SHA-256 is the entry's
   * `publicKeyHash`.
   */
  publicKey: Hex
}

/** One `ResolverOperatorUpdated` event: the operator's whole entry, and where it was written. */
export interface SipaResolverOperatorEvent {
  record: SipaResolverOperatorRecord
  blockNumber: bigint
  logIndex: number
}

const entryOf = (owner: Address, entry: ResolverOperatorArg): SipaResolverOperatorEntry => ({
  owner,
  l2Address: entry.l2Address,
  url: entry.url,
  forwardingTable: entry.oxidePortal,
})

/** The record an event carries. It throws when the event's key does not hash to its entry's hash. */
function recordOf(
  owner: Address,
  entry: ResolverOperatorArg,
  publicKey: Hex,
): SipaResolverOperatorRecord {
  const keyHash = sha256(publicKey)
  if (keyHash.toLowerCase() !== entry.publicKeyHash.toLowerCase()) {
    throw new Error(`the public key of ${owner} hashes to ${keyHash}, not to its entry's hash`)
  }
  return { ...entryOf(owner, entry), publicKey }
}

/**
 * The registry's operator writes in `range`, in block order.
 *
 * `range` is required and has no default: for a manifest that names no `resolverOperator`, a window
 * that hides the legitimate operator while showing a recent impostor makes the impostor the only
 * match. Pass a window that starts at or before the deployment whose portal you will select for —
 * its record cannot predate it.
 */
export async function readSipaResolverOperatorEvents(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<SipaResolverOperatorEvent[]> {
  const history = await readResolverOperatorHistory(publicClient, accountMetadataRegistry, range)
  return history.map(({ owner, entry, publicKey, blockNumber, logIndex }) => ({
    record: recordOf(owner, entry, publicKey),
    blockNumber,
    logIndex,
  }))
}

/**
 * Each operator's current record: its last event, in the order operators first appear. An empty
 * `url` is the registry's uninitialized sentinel, so that operator is dropped.
 */
export function sipaResolverOperatorsOf(
  events: readonly SipaResolverOperatorEvent[],
): SipaResolverOperatorRecord[] {
  const last = new Map<string, SipaResolverOperatorRecord>()
  for (const { record } of events) last.set(record.owner.toLowerCase(), record)
  return [...last.values()].filter((record) => record.url.length > 0)
}

/** What the resolver reads to derive an address for `account`: its user record and the operator it names. */
export interface AccountResolution {
  l2Address: Hex
  rollupVersion: bigint
  /** The commitment to the account's resolver shared secret. */
  sharedSecretCommitment: Hex
  operator: SipaResolverOperatorEntry
}

/**
 * The user record of `account` and the operator entry it names, read the way the resolver gateway
 * reads them before it derives an address. Null when `account` has no record (`getUserRecord`
 * reverts on one).
 */
export async function readAccountResolution(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  account: Address,
): Promise<AccountResolution | null> {
  // The record is read beside the check, in one round trip; its revert matters only with a record.
  const [has, record] = await Promise.allSettled([
    hasUserRecord(publicClient, accountMetadataRegistry, account),
    getUserRecord(publicClient, accountMetadataRegistry, account),
  ])
  if (has.status === "rejected") throw has.reason
  if (!has.value) return null
  if (record.status === "rejected") throw record.reason
  const user = record.value
  const entry = await readResolverOperator(
    publicClient,
    accountMetadataRegistry,
    user.resolverOperator,
  )
  return {
    l2Address: user.l2Address,
    rollupVersion: user.rollupVersion,
    sharedSecretCommitment: user.sharedSecretCommitment,
    operator: entryOf(user.resolverOperator, entry),
  }
}

/** What a deployment's manifest says about the resolver operator serving it. */
export interface ManifestResolverOperator {
  /** The table the operator's record commits to. */
  forwardingTable: string
  /** The record's owner. Absent on manifests that predate it. */
  resolverOperator?: string
  /** Picks the operator only when the manifest names no `resolverOperator`. */
  resolverGatewayUrl?: string
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/**
 * The latest of `records` written by the operator serving the manifest's forwarding table. Records
 * outlive deployment rolls, so one for a retired table is skipped.
 *
 * `setResolverOperator` is permissionless: a squatter can copy every field of a record except its
 * owner. So a manifest that names its `resolverOperator` picks by owner and table alone, whatever
 * URL the record carries. A manifest that predates the field picks the one owner whose record
 * matches its table and gateway URL, and fails closed when more than one does.
 */
export function selectManifestResolverOperator<R extends SipaResolverOperatorEntry>(
  records: readonly R[],
  manifest: ManifestResolverOperator,
): R {
  const { forwardingTable, resolverOperator, resolverGatewayUrl } = manifest
  const candidates = records.filter(
    (record) =>
      sameAddress(record.forwardingTable, forwardingTable) &&
      (resolverOperator
        ? sameAddress(record.owner, resolverOperator)
        : !resolverGatewayUrl || record.url === resolverGatewayUrl),
  )
  const owners = new Set(candidates.map((record) => record.owner.toLowerCase()))
  if (owners.size === 0) {
    throw new Error(
      `no resolver-operator record${resolverOperator ? ` of ${resolverOperator}` : ""} matches ` +
        `the manifest forwarding table ${forwardingTable} (${records.length} record(s))`,
    )
  }
  if (owners.size > 1) {
    throw new Error(
      `${owners.size} resolver operators match the manifest forwarding table ${forwardingTable} ` +
        "and the manifest names none of them — refusing to pick one (anti-squatter fail-closed).",
    )
  }
  return candidates[candidates.length - 1]!
}

/**
 * `ResolverOperatorUpdated` as a registry from before shared secret commitments emits it: the entry holds the
 * operator's secp256k1 key, the ECDH counterparty of the account's shared secret salts.
 */
const LEGACY_OPERATOR_EVENT_ABI = parseAbi([
  "struct K1Point { uint256 x; uint256 y; }",
  "struct ResolverOperator { K1Point publicKey; bytes32 l2Address; string url; address oxidePortal; }",
  "event ResolverOperatorUpdated(address indexed resolverOperator, ResolverOperator entry)",
])

/** One write of an operator's entry, in either schema. */
interface OperatorWrite {
  record: SipaResolverOperatorEntry
  /** The operator's secp256k1 key, on a registry from before shared secret commitments. */
  resolverPublicKey?: SipaK1Point
  blockNumber: bigint
  logIndex: number
}

type OperatorHistory = OperatorWrite[]

/** The registry's operator writes over `range` in both schemas, in chain order. */
async function readOperatorWrites(
  publicClient: PublicClient,
  registry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<OperatorHistory> {
  const [current, legacy] = await Promise.all([
    readResolverOperatorHistory(publicClient, registry, range),
    readBlockRange(range, (fromBlock, toBlock) =>
      publicClient.getContractEvents({
        address: registry,
        abi: LEGACY_OPERATOR_EVENT_ABI,
        eventName: "ResolverOperatorUpdated",
        fromBlock,
        toBlock,
        strict: true,
      }),
    ),
  ])
  const writes: OperatorWrite[] = [
    ...current.map(({ owner, entry, blockNumber, logIndex }) => ({
      record: entryOf(owner, entry),
      blockNumber,
      logIndex,
    })),
    ...chainOrder(legacy).map(({ args: { resolverOperator, entry }, blockNumber, logIndex }) => ({
      record: {
        owner: resolverOperator,
        l2Address: entry.l2Address,
        url: entry.url,
        forwardingTable: entry.oxidePortal,
      },
      resolverPublicKey: { x: entry.publicKey.x, y: entry.publicKey.y },
      blockNumber,
      logIndex,
    })),
  ]
  return writes.sort((a, b) =>
    a.blockNumber !== b.blockNumber
      ? a.blockNumber < b.blockNumber
        ? -1
        : 1
      : a.logIndex - b.logIndex,
  )
}

/** Blocks re-read below the cursor, so a reorged log is replaced. */
const HISTORY_REORG_OVERLAP_BLOCKS = 128n

/** The operator history read so far, by chain, registry and start block: its logs and the block they run to. */
const operatorHistories = new Map<string, Promise<{ logs: OperatorHistory; through: bigint }>>()

export function resetResolverOperatorHistoryForTests(): void {
  operatorHistories.clear()
}

/**
 * The registry's operator history over `range`. Each session reads a registry's history once and then only the blocks
 * past what it read, so every scan of one deployment shares one read.
 */
function operatorHistory(
  publicClient: PublicClient,
  registry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<OperatorHistory> {
  const key = `${publicClient.chain?.id ?? "?"}:${registry.toLowerCase()}:${range.fromBlock}`
  const known = operatorHistories.get(key)
  const read = (async () => {
    const cached = await known?.catch(() => undefined)
    if (cached && cached.through >= range.toBlock) return cached
    const overlap = cached ? cached.through + 1n - HISTORY_REORG_OVERLAP_BLOCKS : range.fromBlock
    const fromBlock = overlap > range.fromBlock ? overlap : range.fromBlock
    const fresh = await readOperatorWrites(publicClient, registry, {
      fromBlock,
      toBlock: range.toBlock,
    })
    const kept = cached?.logs.filter((log) => log.blockNumber < fromBlock) ?? []
    return { logs: [...kept, ...fresh], through: range.toBlock }
  })()
  operatorHistories.set(key, read)
  // A failed read keeps what was read before it.
  read.catch(() => {
    if (operatorHistories.get(key) !== read) return
    if (known) operatorHistories.set(key, known)
    else operatorHistories.delete(key)
  })
  return read.then(({ logs }) => logs.filter((log) => log.blockNumber <= range.toBlock))
}

/**
 * Historical senders for one deployment: every sender its operator published for the deployment's
 * table, under any gateway URL, so a URL change keeps the senders from before it.
 */
export async function fetchHistoricalSipaResolverOperators(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
  manifest: ManifestResolverOperator,
): Promise<SipaResolverOperatorEntry[]> {
  const history = await operatorHistory(publicClient, accountMetadataRegistry, range)
  const records = history.map(({ record }) => record)
  const { owner } = selectManifestResolverOperator(records, manifest)
  return [
    ...new Map(
      records
        .filter(
          (record) =>
            sameAddress(record.owner, owner) &&
            sameAddress(record.forwardingTable, manifest.forwardingTable),
        )
        .map((record) => [record.l2Address.toLowerCase(), record]),
    ).values(),
  ]
}

/**
 * Every (operator, key) pair a registry from before shared secret commitments published over `range`. A
 * registration address salted before the self-SIPA key used its signup operator's key of its day,
 * which a later rotation may have replaced. A registry that holds shared secret commitments has none.
 */
export async function fetchHistoricalResolverKeys(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<{ owner: Address; resolverPublicKey: SipaK1Point }[]> {
  const history = await operatorHistory(publicClient, accountMetadataRegistry, range)
  return [
    ...new Map(
      history.flatMap(({ record: { owner }, resolverPublicKey: key }) =>
        key
          ? [
              [
                `${owner.toLowerCase()}:${key.x}:${key.y}`,
                { owner, resolverPublicKey: key },
              ] as const,
            ]
          : [],
      ),
    ).values(),
  ]
}
