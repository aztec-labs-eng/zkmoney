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
 * Lives in sdk because these are contract reads; front-core never originates
 * a contract call.
 */

import type { Address, Hex, PublicClient } from "viem"
import {
  getUserRecord,
  hasUserRecord,
  readResolverOperator,
  type ResolverOperatorArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { readResolverOperatorHistory } from "@obsidion/l1-contracts/resolver_operator_history.js"
import type { SipaK1Point } from "./sipaStealth.js"

export interface SipaResolverOperatorRecord {
  /** The operator's L1 record-owner EOA (the `setResolverOperator` caller). */
  owner: Address
  /** The L2 account the operator broadcasts SIPA notes from — the `registerSender` target. */
  l2Address: Hex
  /** The operator's CCIP gateway URL template. */
  url: string
  /** The ForwardingTable the operator's SIPAs commit to. */
  forwardingTable: Address
  /** The operator's stealth-derivation key — the ECDH counterparty a self-resolving
   * recipient derives against, not the recipient's own key. */
  resolverPublicKey: SipaK1Point
}

/** One `ResolverOperatorUpdated` event: the operator's whole entry, and where it was written. */
export interface SipaResolverOperatorEvent {
  record: SipaResolverOperatorRecord
  blockNumber: bigint
  logIndex: number
}

const recordOf = (owner: Address, entry: ResolverOperatorArg): SipaResolverOperatorRecord => ({
  owner,
  l2Address: entry.l2Address,
  url: entry.url,
  forwardingTable: entry.oxidePortal,
  resolverPublicKey: entry.publicKey,
})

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
  return history.map(({ owner, entry, blockNumber, logIndex }) => ({
    record: recordOf(owner, entry),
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
  /** The account's registered stealth key. */
  publicKey: SipaK1Point
  operator: SipaResolverOperatorRecord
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
    publicKey: user.publicKey,
    operator: {
      owner: user.resolverOperator,
      l2Address: entry.l2Address,
      url: entry.url,
      forwardingTable: entry.oxidePortal,
      resolverPublicKey: entry.publicKey,
    },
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
export function selectManifestResolverOperator(
  records: readonly SipaResolverOperatorRecord[],
  manifest: ManifestResolverOperator,
): SipaResolverOperatorRecord {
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

type OperatorHistory = Awaited<ReturnType<typeof readResolverOperatorHistory>>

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
    const fresh = await readResolverOperatorHistory(publicClient, registry, {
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
): Promise<SipaResolverOperatorRecord[]> {
  const history = await operatorHistory(publicClient, accountMetadataRegistry, range)
  const records = history.map(({ owner, entry }) => recordOf(owner, entry))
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
 * Every (operator, key) pair the registry published over `range`. A registration address salted
 * before the self-SIPA key used its signup operator's key of its day, which a later rotation may
 * have replaced.
 */
export async function fetchHistoricalResolverKeys(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<{ owner: Address; resolverPublicKey: SipaK1Point }[]> {
  const history = await operatorHistory(publicClient, accountMetadataRegistry, range)
  return [
    ...new Map(
      history.map(({ owner, entry: { publicKey } }) => [
        `${owner.toLowerCase()}:${publicKey.x}:${publicKey.y}`,
        { owner, resolverPublicKey: publicKey },
      ]),
    ).values(),
  ]
}
