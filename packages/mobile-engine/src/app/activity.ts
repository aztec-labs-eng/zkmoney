// The account's activity: the transfers and links the chain gives back and the deposits the page
// replays, merged by the web wallet's feed and put in the words the app lists.
import { DEFAULT_DECIMALS, type Network } from "@obsidion/core/constants"
import {
  checkSpentViaPaylinkService,
  createCatchUp,
  createClock,
  createContactsByL2,
  createPaylinks,
  createTagForwardResolver,
  createTransferEventSource,
  createTransfers,
  depositAmounts,
  depositPhaseCopy,
  derived,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  l2ExplorerTxEffectsBase,
  normalizeTag,
  rebuildPaylinks,
  selectContactDirectory,
  selectFeed,
  sweepLinks,
  TransferEventScanner,
  validateAddress,
  type Contacts,
  type Database,
  type FeedItem,
  type FeedSources,
  type Operations,
  type Paylinks,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type SipaDeposits,
  type TokenTransaction,
  type Transaction,
  type TransferScanPass,
} from "@obsidion/front-core/headless"
import {
  decodePaylinkInline,
  PaylinkService,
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

/**
 * The sources the page has none of: it keeps no requests, withdrawals or moves. Its one operation is
 * a link's take-back.
 */
const none = (): Omit<
  FeedSources,
  "rows" | "links" | "deposits" | "catchingUp" | "now" | "operations"
> => ({
  requests: [],
  requestsLoaded: true,
  withdrawals: { records: [], hydrated: true },
  bridgeIns: { records: [], hydrated: true },
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: { records: [], loaded: true, failed: false },
  movesReplayed: true,
  oldVersionWithdrawals: [],
  processing: new Map(),
  rotations: [],
})

export interface ActivityDeps {
  /** The account's own part of the wallet store. */
  db: Database
  now: () => number
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** Main's token. */
  token: TokenService
  info: { address: string; symbol: string; decimals: number }
  contracts: ContractService
  deposits: Pick<SipaDeposits, "view">
  /** Re-derives each link's creator-only refund material. */
  masterSecret: Fr
  tag?: string
  network: Network
  nodeUrl: string
  /** A fresh registry read of a name, for the names a transfer carries. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's contact book, which names a transfer's other side and files a new sender. */
  contacts: Contacts
  /** The account's operations: a take-back's record is its refund's row. */
  operations: Operations
  /** The chain's seconds: a link offers no take-back until they are read. */
  chainNow: ReadonlyStore<number | undefined>
  /** The address a rebuilt link is stored at: the whole link, which its take-back decodes. */
  linkFor(params: RecoveredPaylinkParams): string
}

export interface AccountActivity {
  /** One pass of the transfer scan. False when a part of it could not complete. */
  scan(pass: TransferScanPass): Promise<boolean>
  /** Rebuilds the links the account made and settles the claimed ones. False when a link waits. */
  links(signal: AbortSignal): Promise<boolean>
  list: ReadonlyStore<EngineActivity>
  /** The account's transfers, newest first. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
  /** The links the account made, which a take-back reads and marks. */
  paylinks: Paylinks
}

export function openActivity(deps: ActivityDeps): AccountActivity {
  const { wallet, account, token, contracts, info } = deps
  const accountAddress = account.getAddress().toString()
  const transfers = createTransfers({ db: deps.db, now: deps.now })
  const links = createPaylinks({ db: deps.db, transfers })
  const catchUp = createCatchUp()
  const source = createTransferEventSource({
    wallet,
    tokenAddress: info.address,
    accountAddress,
    contractService: contracts,
  })
  const scanner = new TransferEventScanner({
    source,
    db: deps.db,
    transactionStore: transfers,
    tags: createTagForwardResolver(deps.resolveTag),
    contacts: createContactsByL2(deps.contacts),
    token: info,
    catchUp,
  })
  const paylinks = new PaylinkService(wallet, account, token, contracts)
  const explorer = l2ExplorerTxEffectsBase(deps.network, deps.nodeUrl)
  const empty = none()

  const transactions = transfers.where("time", { reverse: true })
  const sources = derived(
    [
      transactions,
      links.view,
      deps.deposits.view,
      deps.operations.view,
      catchUp.status,
      createClock(CLOCK_MS, deps.now),
    ] as const,
    (rows, links, deposits, operations, catchingUp, now): FeedSources => ({
      ...empty,
      rows,
      links,
      deposits,
      operations,
      catchingUp,
      now,
    }),
  )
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
    scan: (pass) =>
      scanner.pass(
        {
          accountAddress,
          accountTag: deps.tag ?? accountAddress,
          networkId: wallet.networkId,
        },
        pass,
      ),
    async links(signal) {
      const { complete } = await rebuildPaylinks({
        source,
        db: deps.db,
        accountAddress,
        masterSecret: deps.masterSecret,
        networkId: wallet.networkId,
        signal,
        paylinkService: paylinks,
        linkFor: deps.linkFor,
        store: transfers,
        links,
        token: info,
        now: deps.now,
      })
      if (signal.aborted) return complete
      await sweepLinks(
        {
          checkSpent: checkSpentViaPaylinkService(paylinks),
          links,
          operations: deps.operations,
          transfers,
        },
        wallet.networkId,
        signal,
      )
      return complete
    },
    list,
    transactions,
    paylinks: links,
  }
}

const tagOf = (value: string | undefined) => (value ? normalizeTag(value) ?? undefined : undefined)

/** A stored link as it is shared: in its short form when its create announced one. */
function shareUrl(stored: string): string | undefined {
  const at = stored.indexOf("#")
  try {
    return `${stored.slice(0, at + 1)}${paylinkFragment(decodePaylinkInline(stored.slice(at + 1)))}`
  } catch {
    // A link stored before the page kept whole links is its short form already.
    return stored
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
