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
  owner: Address
  l2Address: Hex
  url: string
  forwardingTable: Address
  resolverPublicKey: SipaK1Point
}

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

export function sipaResolverOperatorsOf(
  events: readonly SipaResolverOperatorEvent[],
): SipaResolverOperatorRecord[] {
  const last = new Map<string, SipaResolverOperatorRecord>()
  for (const { record } of events) last.set(record.owner.toLowerCase(), record)
  return [...last.values()].filter((record) => record.url.length > 0)
}

export interface AccountResolution {
  l2Address: Hex
  rollupVersion: bigint
  publicKey: SipaK1Point
  operator: SipaResolverOperatorRecord
}

export async function readAccountResolution(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  account: Address,
): Promise<AccountResolution | null> {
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

export interface ManifestResolverOperator {
  forwardingTable: string
  resolverOperator?: string
  resolverGatewayUrl?: string
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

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

const HISTORY_REORG_OVERLAP_BLOCKS = 128n

const operatorHistories = new Map<string, Promise<{ logs: OperatorHistory; through: bigint }>>()

export function resetResolverOperatorHistoryForTests(): void {
  operatorHistories.clear()
}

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
  read.catch(() => {
    if (operatorHistories.get(key) !== read) return
    if (known) operatorHistories.set(key, known)
    else operatorHistories.delete(key)
  })
  return read.then(({ logs }) => logs.filter((log) => log.blockNumber <= range.toBlock))
}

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
