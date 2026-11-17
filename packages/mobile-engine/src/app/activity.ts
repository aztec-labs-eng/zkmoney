// The account's activity: the transfers and links the chain gives back and the deposits the page
// replays, merged by the web wallet's feed and put in the words the app lists.
import { DEFAULT_DECIMALS, type Network } from "@obsidion/core/constants"
import {
  chainPass,
  createClock,
  createContactsByL2,
  createTagForwardResolver,
  depositAmounts,
  depositPhaseCopy,
  derived,
  feedBase,
  feedSources,
  fixed as fixedService,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  l2ExplorerTxEffectsBase,
  memoryStore,
  normalizeTag,
  selectContactDirectory,
  selectFeed,
  transferScan,
  validateAddress,
  WalletSyncCoordinator,
  type BalanceStore,
  type CatchUp,
  type Contacts,
  type Database,
  type FeedItem,
  type Milestones,
  type Operations,
  type Paylinks,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type SipaDeposits,
  type TokenTransaction,
  type Transaction,
  type Transfers,
  type TransferScan,
} from "@obsidion/front-core"
import {
  createWalletSyncSource,
  decodePaylinkInline,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RecoveredPaylinkParams,
  type TokenService,
} from "@obsidion/sdk"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { ActivityItem, Counterparty, EngineActivity } from "../protocol"
import { paylinkFragment } from "./payments"

/** Link statuses turn on wall time, such as a claim window's end. */
const CLOCK_MS = 60_000

/** A source the page has none of, as an empty slot of the feed. */
const fixed = <T>(value: T): ReadonlyStore<T> => memoryStore(value).readonly

export interface ActivityDeps {
  /** The account's own part of the wallet store. */
  db: Database
  now: () => number
  transfers: Transfers
  links: Paylinks
  /** The transfer scan's, which the Session's Milestones also follow. */
  catchUp: CatchUp
  /** The scan's refreshes read only while the page shows. */
  visible: ReadonlyStore<boolean>
  /** Where each pass stores Main's balance, read at the anchor it scanned at. */
  balance: { store: Pick<BalanceStore, "write">; scope: string }
  /** Each pass marks the first balance and the history at head. */
  milestones: Pick<Milestones, "mark">
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** Main's token. */
  token: TokenService
  info: { address: string; symbol: string; decimals: number }
  contracts: ContractService
  deposits: Pick<SipaDeposits, "view">
  /** The account's payments: a link's funding is its operation's. */
  operations: Pick<Operations, "view">
  /** Re-derives each link's creator-only refund material. */
  masterSecret: Fr
  tag?: string
  network: Network
  nodeUrl: string
  /** A fresh registry read of a name, for the names a transfer carries. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's contact book, which names a transfer's other side and files a new sender. */
  contacts: Contacts
  /** The chain's seconds: a link offers no take-back until they are read. */
  chainNow: ReadonlyStore<number | undefined>
  /** The address a rebuilt link is stored at: the whole link, which its take-back decodes. */
  linkFor(params: RecoveredPaylinkParams): string
}

export interface AccountActivity {
  /** The transfer scan, which stores Main's balance and each token `alsoRead` adds at every pass. */
  scan: TransferScan
  /** A pass over the links the account made: their rebuild from chain, then the claim sweep. */
  links: ReturnType<typeof chainPass>
  list: ReadonlyStore<EngineActivity>
  /** The account's transfers, newest first. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
}

export function openActivity(deps: ActivityDeps): AccountActivity {
  const { wallet, account, token, contracts, info, transfers, links, catchUp } = deps
  const accountAddress = account.getAddress().toString()
  // As the web wallet's Session builds it, over the signed-in account's fixed Services.
  const scan = transferScan({
    wallet: fixedService("wallet", wallet),
    account: fixedService("account", account),
    token: fixedService("token", token),
    contractService: fixedService("contractService", contracts),
    now: deps.now,
    tag: () => deps.tag,
    visible: deps.visible,
    coordinator: (ready, readBalances) =>
      new WalletSyncCoordinator({
        source: createWalletSyncSource({
          readBalances,
          prepareToken: async () => void (await ready.token.getTokenContract()),
          wallet: ready.wallet,
          tokenAddress: info.address,
          accountAddress,
          contractService: ready.contractService,
        }),
        db: deps.db,
        transactionStore: transfers,
        tags: createTagForwardResolver(deps.resolveTag),
        contacts: createContactsByL2(deps.contacts),
        token: info,
        catchUp,
        balance: { ...deps.balance, tokenAddress: info.address },
        milestones: deps.milestones,
      }),
  })
  const explorer = l2ExplorerTxEffectsBase(deps.network, deps.nodeUrl)
  const empty = { records: [], loaded: true, failed: false }

  const transactions = transfers.where("time", { reverse: true })
  // The page keeps no requests, withdrawals or moves: a slot it has no source for stays empty.
  const base = feedBase(
    { view: fixed([]), loaded: fixed(true) },
    { list: fixed({ records: [], hydrated: true }) },
    deps.deposits,
    { list: fixed({ records: [], hydrated: true }) },
    fixed(new Map()),
    links,
    deps.operations,
    { view: fixed(empty) },
    fixed(true),
    {
      upgrades: fixed({ loaded: true, value: { items: [], recipients: new Set(), loaded: true } }),
      oldVersionWithdrawals: fixed({ records: [], hydrated: true }),
    },
    fixed(empty),
    catchUp.status,
    createClock(CLOCK_MS, deps.now),
  )
  const sources = feedSources(base, transactions)
  const list = derived(
    [sources, deps.contacts.view, deps.chainNow] as const,
    (sources, book, chainNowSec): EngineActivity => {
      const { contacts, hydrated, failed } = selectContactDirectory(book)
      const feed = selectFeed(sources, {
        contacts: { rows: contacts, hydrated, failed },
        registrations: { records: [], ...(deps.tag && { handle: deps.tag }) },
        account: accountAddress,
        activeNetworkId: wallet.networkId,
        ...(chainNowSec !== undefined && { chainNowSec }),
      })
      return {
        items: activityItems(feed.items, (hash) => `${explorer}${hash}`),
        complete: feed.hydrated,
      }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )

  return {
    scan,
    links: chainPass({
      transfers,
      paylinks: links,
      operations: deps.operations,
      db: deps.db,
      secretKey: async () => deps.masterSecret,
      endpointScope: () => undefined,
      linkFor: deps.linkFor,
    }),
    list,
    transactions,
  }
}

const tagOf = (value: string | undefined) => (value ? normalizeTag(value) ?? undefined : undefined)

/** A stored link as it is shared: in its short form when its create announced one. */
function shareUrl(stored: string): string | undefined {
  const at = stored.indexOf("#")
  try {
    return `${stored.slice(0, at + 1)}${paylinkFragment(decodePaylinkInline(stored.slice(at + 1)))}`
  } catch {
    return undefined
  }
}

/** Who a transfer went to or came from, as the web wallet's rows name them. */
function counterpartyOf(item: Extract<FeedItem, { kind: "tx" }>): Counterparty {
  const tx = item.tx as TokenTransaction
  const other = item.direction === "out" ? tx.to : tx.from
  if (item.direction === "in" && isZeroAddress(other)) return { faucet: true }
  const address =
    (item.direction === "out" ? tx.recipientL2Address : tx.senderL2Address) ??
    (other && validateAddress(other) ? other : undefined)
  const tag =
    tagOf(item.contact?.tag) ??
    tagOf(item.direction === "out" ? tx.toTag : undefined) ??
    (other && !validateAddress(other) ? tagOf(other) : undefined)
  return { ...(tag && { tag }), ...(address && { address }) }
}

/** The feed's items the page has sources for, as the app lists them. */
export function activityItems(
  items: readonly FeedItem[],
  txUrl: (hash: string) => string,
): ActivityItem[] {
  return items.flatMap((item): ActivityItem[] => {
    const base = { id: item.id, ts: item.ts, direction: item.direction, pending: item.pending }
    const onChain = (hash: string | undefined) => (hash ? { tx: { hash, url: txUrl(hash) } } : {})
    const noted = (note: string | undefined) => (note ? { note } : {})
    const amount = (atomic: bigint, decimals: number) => ({
      amount: { atomic: atomic.toString(), decimals },
    })
    switch (item.kind) {
      case "tx": {
        const { tx } = item
        const shared = {
          ...base,
          ...amount(item.amount.atomic, item.amount.decimals),
          ...onChain(tx.txHash || undefined),
          ...noted((tx as TokenTransaction).memo),
          state: tx.status,
        }
        if (item.link) {
          return [
            {
              ...shared,
              kind: "paylink",
              created: false,
              title: item.link.title,
              ...(item.link.statusLabel && { label: item.link.statusLabel }),
            },
          ]
        }
        return [{ ...shared, kind: "transfer", counterparty: counterpartyOf(item) }]
      }
      case "link": {
        const { link, view } = item
        const url = view.canShare && link.paylink ? shareUrl(link.paylink) : undefined
        return [
          {
            ...base,
            ...amount(item.amount.atomic, item.amount.decimals),
            ...onChain(link.txHash || undefined),
            ...noted(link.memo),
            kind: "paylink",
            state: FUNDING_STATUS[item.funding],
            created: true,
            title: view.title,
            ...(view.statusLabel && { label: view.statusLabel }),
            ...(url && { url }),
            ...(link.untilClaimable !== undefined && { claimableUntil: link.untilClaimable }),
            ...(item.creatorAction && { recovery: item.creatorAction }),
            ...(link.refundableUntil !== undefined && { refundableUntil: link.refundableUntil }),
          },
        ]
      }
      case "deposit": {
        const { record } = item
        const label = depositPhaseCopy(record).pill
        // A record that swaps into its row token holds that token's amounts; a past payment its own.
        const decimals = record.rowToken
          ? DEFAULT_DECIMALS
          : record.tokenDecimals ?? DEFAULT_DECIMALS
        const { grossAtomic, netAtomic, feeKnown } = depositAmounts(record, decimals)
        // Only a net that the balance gains credits it; else the row shows what reached the address.
        const credited = (feeKnown || record.netAmount != null) && netAtomic > 0n
        const figure = isNativeEth(record.tokenAddress)
          ? {}
          : credited
          ? amount(netAtomic, decimals)
          : grossAtomic > 0n
          ? amount(grossAtomic, decimals)
          : {}
        return [
          {
            ...base,
            ...figure,
            kind: "deposit",
            ...(label && { label }),
            ...(!credited && "amount" in figure && { gross: true as const }),
          },
        ]
      }
      default:
        return []
    }
  })
}
