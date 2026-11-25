// The account's activity: the transfers and links the chain gives back and the deposits the page
// replays, merged by the web wallet's feed and put in the words the app lists.
import { DEFAULT_DECIMALS, type Network } from "@obsidion/core/constants"
import {
  createClock,
  depositAmounts,
  depositPhaseCopy,
  derived,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  l2ExplorerTxEffectsBase,
  normalizeTag,
  selectContactDirectory,
  selectFeed,
  syncCatchUp,
  validateAddress,
  type Contacts,
  type Paylinks,
  type FeedItem,
  type FeedSources,
  type Operations,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposits,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { ActivityItem, Counterparty, EngineActivity } from "../protocol"

/** Link statuses turn on wall time, such as a claim window's end. */
const CLOCK_MS = 60_000

/** The sources the page has none of: it keeps no requests, withdrawals or moves. */
const none = (): Omit<
  FeedSources,
  "rows" | "links" | "deposits" | "operations" | "catchingUp" | "now"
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
  transactions: ReadonlyStore<RecordSet<Transaction>>
  /** The Session's stores of the account's links and operations. */
  links: Pick<Paylinks, "view">
  operations: Pick<Operations, "view">
  now: () => number
  wallet: ObsidionWallet
  account: ObsidionAccount
  deposits: Pick<SipaDeposits, "view">
  tag?: string
  network: Network
  nodeUrl: string
  /** The account's contact book, which names a transfer's other side. */
  contacts: Contacts
}

export interface AccountActivity {
  list: ReadonlyStore<EngineActivity>
}

/** The account's feed, over the stores the Session's scan and link sweep fill. */
export function openActivity(deps: ActivityDeps): AccountActivity {
  const { wallet, account, transactions } = deps
  const accountAddress = account.getAddress().toString()
  const explorer = l2ExplorerTxEffectsBase(deps.network, deps.nodeUrl)
  const empty = none()

  const sources = derived(
    [
      transactions,
      deps.links.view,
      deps.deposits.view,
      deps.operations.view,
      syncCatchUp.status,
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
    [sources, deps.contacts.view] as const,
    (sources, book): EngineActivity => {
      const { contacts, hydrated, failed } = selectContactDirectory(book)
      const feed = selectFeed(sources, {
        contacts: { rows: contacts, hydrated, failed },
        registrations: { records: [], ...(deps.tag && { handle: deps.tag }) },
        account: accountAddress,
        activeNetworkId: wallet.networkId,
      })
      return {
        items: activityItems(feed.items, (hash) => `${explorer}${hash}`),
        complete: feed.hydrated,
      }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )

  return { list }
}

const tagOf = (value: string | undefined) => (value ? normalizeTag(value) ?? undefined : undefined)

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
            ...(view.canShare && link.paylink && { url: link.paylink }),
            ...(link.untilClaimable !== undefined && { claimableUntil: link.untilClaimable }),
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
