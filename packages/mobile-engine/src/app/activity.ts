// The account's activity: the Session's feed, put in the words the app lists.
import { DEFAULT_DECIMALS, type Network } from "@obsidion/core/constants"
import {
  depositAmounts,
  depositPhaseCopy,
  derived,
  fulfillingReceive,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  l2ExplorerTxEffectsBase,
  normalizeTag,
  payerForPaidLink,
  selectContactDirectory,
  selectFeed,
  validateAddress,
  type ContactRow,
  type Contacts,
  type FeedItem,
  type FeedSources,
  type ReadonlyStore,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { ActivityItem, Counterparty, EngineActivity } from "../protocol"

export interface ActivityDeps {
  /** The Session's feed: its rows, links, requests, deposits and operations. */
  feed: ReadonlyStore<FeedSources>
  wallet: ObsidionWallet
  account: ObsidionAccount
  tag?: string
  network: Network
  nodeUrl: string
  /** The account's contact book, which names a transfer's other side. */
  contacts: Contacts
}

export interface AccountActivity {
  list: ReadonlyStore<EngineActivity>
}

/** The account's feed, in the words the app lists. */
export function openActivity(deps: ActivityDeps): AccountActivity {
  const { wallet, account } = deps
  const accountAddress = account.getAddress().toString()
  const explorer = l2ExplorerTxEffectsBase(deps.network, deps.nodeUrl)
  const list = derived(
    [deps.feed, deps.contacts.view] as const,
    (sources, book): EngineActivity => {
      const { contacts, hydrated, failed } = selectContactDirectory(book)
      const feed = selectFeed(sources, {
        contacts: { rows: contacts, hydrated, failed },
        registrations: { records: [], ...(deps.tag && { handle: deps.tag }) },
        account: accountAddress,
        activeNetworkId: wallet.networkId,
      })
      return {
        items: activityItems(feed.items, (hash) => `${explorer}${hash}`, {
          rows: sources.rows.records,
          contacts,
        }),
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
  /** The rows that hold the receive that paid a request link, and the contacts that name its payer. */
  paidBy: { rows: readonly Transaction[]; contacts: readonly ContactRow[] } = {
    rows: [],
    contacts: [],
  },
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
      case "request":
      case "paidLink": {
        // The page makes only request links: it neither sends nor receives a request to a contact.
        if (item.kind === "request" && item.role !== "outgoingLink") return []
        // A link paid by a receive the scan holds lists as that transfer, payer and hash included.
        const receive = item.kind === "paidLink" && fulfillingReceive(item.request, paidBy.rows)
        if (receive) {
          const payer = payerForPaidLink(item.request, paidBy.rows, paidBy.contacts)
          return activityItems(
            [
              {
                ...base,
                ts: receive.timestamp,
                kind: "tx",
                tx: receive,
                amount: item.amount,
                ...(payer?.contact && { contact: payer.contact }),
              },
            ],
            txUrl,
          )
        }
        return [
          {
            ...base,
            ...amount(item.amount.atomic, item.amount.decimals),
            ...noted(item.request.note),
            kind: "request",
            paid: item.kind === "paidLink",
          },
        ]
      }
      default:
        return []
    }
  })
}
