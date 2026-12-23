// The account's activity: the Session's feed, in the web wallet's words for each row.
import type { Network } from "@obsidion/core/constants"
import {
  chainSeconds,
  depositSender,
  derived,
  fulfillingReceive,
  isZeroAddress,
  l1TxUrl,
  liveStore,
  memoryStore,
  isUserLabel,
  l2ExplorerTxEffectsBase,
  nonContactInbox,
  normalizeTag,
  payerForPaidLink,
  selectContactDirectory,
  selectFeed,
  validateAddress,
  type ChainClock,
  type ContactRow,
  type Contacts,
  type EnsNames,
  type FeedItem,
  type FeedSources,
  type LinkOrigins,
  type PaylinkRecord,
  type PaymentRequest,
  type ReadonlyStore,
  type Registrations,
  type SipaDeposit,
  type SplitRecord,
  type TokenTransaction,
  type Transaction,
  type Arriving,
  type HoldingPrice,
  type QueryState,
  type SavingsMoveTiming,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import copy from "@obsidion/wallet-features/activity/activityRow.copy"
import requestCopy from "@obsidion/wallet-features/contacts/RequestDetailModal/RequestDetailModal.copy"
import { requestPostState } from "@obsidion/wallet-features/flows/contacts/requestPosts"
import type { ClaimSources } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { requestLinkRow, shareWhoTitle } from "@obsidion/wallet-features/flows/splits/splitPage"
import { shareLine } from "@obsidion/wallet-features/splits/shareWords"
import { fmt } from "@obsidion/wallet-features/fmt"
import { usdFigure } from "@obsidion/wallet-features/format"
import { usdCents } from "@obsidion/wallet-features/money"
import { shortenAddressSm } from "@obsidion/wallet-features/shortenAddr"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import {
  NO_SPLIT_CANCELS,
  withCancellingSplits,
  withSplitEntries,
  type ListedItem,
  type SplitEntry,
} from "@obsidion/wallet-features/splits/splitFeed"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import {
  depositRow,
  linkRow,
  requestRow,
  txRow,
} from "@obsidion/wallet-features/flows/activity/activityRows"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import type {
  ActivityItem,
  Counterparty,
  EngineActivity,
  EngineChats,
  RequestClaim,
} from "../protocol"
import { chatLines, chatPeople, type PostOf } from "./chats"
import { recordDecimals } from "./deposits"
import { walletNames, type WalletNames } from "./ensNames"
import type { ContactAsk } from "./requestNotices"
import { wayWords } from "./splitPage"
import { savingsMoveRow, type MoveRowContext, type SavingsFeedContext } from "./savings"

export interface ActivityDeps {
  /** The Session's feed: its rows, links, requests, deposits and operations. */
  feed: ReadonlyStore<FeedSources>
  /** The account's registrations, live and replaced, which name the deposits that paid for a tag. */
  registrations: ReadonlyStore<{ records: Registrations["records"] }>
  wallet: ObsidionWallet
  account: ObsidionAccount
  tag?: string
  network: Network
  nodeUrl: string
  /** The origins a made link's short link is shared from. */
  links: LinkOrigins
  /** The account's contact book, which names a transfer's other side. */
  contacts: Contacts
  /**
   * Whether the profile names a bridge whose fills the page reads. Until a deposit's funding is read,
   * it names no wallet: a bridge's relayer may have sent it.
   */
  readsFills: boolean
  /** An Ethereum wallet's ENS primary name, which names it where the user saved no name. */
  ensName: EnsNames
  /** The time, which ends a request that expires and moves a day's label. */
  clock: ReadonlyStore<number>
  /** The time each second and now, which fold a cancelled split's row away. */
  seconds: ReadonlyStore<number>
  now: () => number
  /**
   * The account's splits, whose unpaid share requests the list folds into one row each. Absent where
   * the build has no split page to open: each share then lists as its own request.
   */
  splits?: ReadonlyStore<{ records: readonly SplitRecord[] }> | undefined
  /** The chain's time, which offers a link's cancel. The activity polls it while followed. */
  chainClock: ChainClock
  /** What the feed reads of Savings: the holdings' prices and when each balance was read. */
  savings: ReadonlyStore<SavingsFeedContext>
  /** The rollup's timing, which counts down a Savings move's time left. */
  moveTiming: ReadonlyStore<QueryState<SavingsMoveTiming>>
  /** A rotated wallet's previous account, whose deposits and moves the feed tells apart. */
  previousAccount: ReadonlyStore<string | undefined>
  /** What names a payer who says they paid a request another way, and that way. */
  claims: ReadonlyStore<ClaimSources>
}

export interface AccountActivity {
  list: ReadonlyStore<EngineActivity>
  /** Each person's chat, which the web's contact page builds from the same feed. */
  chats: ReadonlyStore<EngineChats>
  /** The open requests the account's contacts sent it, newest first. */
  asks: ReadonlyStore<ContactAsk[]>
  /**
   * The ids of every open request someone sent the account, from a contact or not, once the requests
   * are read. The bell keeps its marks for these.
   */
  asked: ReadonlyStore<string[] | undefined>
  /** The paylink this account made that `list` names `id`. */
  madeLink(id: string): PaylinkRecord | undefined
  /** What each balance is owed but does not hold yet, such as a move's money on its way to Savings. */
  arriving: ReadonlyStore<Arriving>
}

const sameJson = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)

const sameAmounts = (a: ReadonlyMap<string, bigint>, b: ReadonlyMap<string, bigint>) =>
  a.size === b.size && [...a].every(([id, amount]) => b.get(id) === amount)

/** The same money on its way, so a feed change elsewhere posts no new Savings figure. */
const sameArriving = (a: Arriving, b: Arriving) =>
  a.main === b.main &&
  a.savings === b.savings &&
  sameAmounts(a.savingsInto, b.savingsInto) &&
  sameAmounts(a.vaultSwapping, b.vaultSwapping)

/** `seconds` while `on` holds, else 0: a clock that ticks only while something needs it. */
const ticksWhile = (on: ReadonlyStore<boolean>, seconds: ReadonlyStore<number>) =>
  liveStore(0, {
    whileSubscribed(set) {
      let off = () => {}
      const follow = () => {
        off()
        off = on.get() ? seconds.subscribe(() => set(seconds.get())) : () => {}
        set(on.get() ? seconds.get() : 0)
      }
      const offOn = on.subscribe(follow)
      follow()
      return () => {
        offOn()
        off()
      }
    },
  })

/** Where each request's message stands. Nothing is known until the Operations are read. */
const postsOf =
  ({ loaded, records }: FeedSources["operations"]): PostOf =>
  (request) =>
    loaded ? requestPostState(request, records) : undefined

/** What an open request's payer says they paid another way. A split's share has it on its own page. */
function claimOf(
  request: PaymentRequest,
  { methods, contacts }: ClaimSources,
): RequestClaim | undefined {
  if (!request.claimedPaid || request.split) return undefined
  const {
    who,
    amount: atomic,
    method,
  } = requestLinkRow(request, { deposits: [], rows: [], methods })
  const amount = usdCents({ atomic, decimals: request.tokenDecimals })
  const way = method && wayWords(method)
  const line = shareLine({
    status: "claimed",
    amount,
    ...(way && { method: way }),
    even: atomic === 0n,
  })
  return {
    title: shareWhoTitle(who, contacts),
    line: line ?? "",
    ...(atomic > 0n && { amount }),
    ...(way && { method: way }),
  }
}

/** The account's feed, in the words the app lists. */
export function openActivity(deps: ActivityDeps): AccountActivity {
  const { wallet, account } = deps
  const accountAddress = account.getAddress().toString()
  const explorer = l2ExplorerTxEffectsBase(deps.network, deps.nodeUrl)
  // Each poll reads a new time, and only a new block's moves the seconds.
  const chainNowSec = derived([deps.chainClock], chainSeconds)
  const selected = derived(
    [
      deps.feed,
      deps.contacts.view,
      deps.registrations,
      chainNowSec,
      deps.savings,
      deps.previousAccount,
    ] as const,
    (sources, book, { records }, nowSec, savings, previousAccount) => {
      const { contacts, hydrated, failed } = selectContactDirectory(book)
      const feed = selectFeed(sources, {
        ...savings,
        contacts: { rows: contacts, hydrated, failed },
        registrations: { records, ...(deps.tag && { handle: deps.tag }) },
        account: accountAddress,
        activeNetworkId: wallet.networkId,
        ...(nowSec !== undefined && { chainNowSec: nowSec }),
        ...(previousAccount !== undefined && { previousAccount }),
      })
      const current = hydrated && !failed ? contacts : undefined
      return { sources, book: book.records, rows: contacts, contacts: current, feed, savings }
    },
  )
  const names = walletNames(
    derived([selected], ({ feed }) => activityWallets(feed.items, deps.readsFills), sameJson),
    deps.ensName,
  )
  const read = derived(
    [selected, names, deps.moveTiming, deps.clock, deps.claims] as const,
    (selection, ensNames, timing, now, claims) => {
      const { sources, rows, feed, savings } = selection
      const items = activityItems(
        feed.items,
        (hash) => `${explorer}${hash}`,
        { rows: sources.rows.records, contacts: rows },
        (stored) => paylinkRowShareUrl(deps.links, stored, deps.network),
        deps.links.origin,
        savings.holdingPrices,
        { readsFills: deps.readsFills, names: ensNames },
        { ...(timing.status === "ready" && { timing: timing.value }), now },
        postsOf(sources.operations),
        (request) => claimOf(request, claims),
      )
      return { ...selection, items, ensNames }
    },
  )
  // As the web's Requests: the cancels the list saw publishing, and a second clock while one folds.
  let cancels = NO_SPLIT_CANCELS
  const folding = memoryStore(false)
  const foldClock = ticksWhile(folding, deps.seconds)
  // As the web's Activity, a split's unpaid share requests list as one row. Chats keep each one.
  const list = derived(
    [
      read,
      deps.splits ?? memoryStore({ records: [] as readonly SplitRecord[] }).readonly,
      foldClock,
    ],
    ({ sources, feed, items, ensNames }, { records: splits }, tick): EngineActivity => {
      if (!deps.splits)
        return {
          items,
          ...(Object.keys(ensNames).length > 0 && { ensNames }),
          complete: feed.hydrated,
        }
      const next = withCancellingSplits(
        withSplitEntries(feed.items, splits),
        splits,
        sources.operations.records,
        cancels,
        tick || deps.now(),
      )
      cancels = next.seen
      folding.set(Object.keys(cancels.folding).length > 0)
      return {
        items: withSplitRows(items, next.listed),
        ...(Object.keys(ensNames).length > 0 && { ensNames }),
        complete: feed.hydrated,
      }
    },
    sameJson,
  )
  // ponytail: every chat is built again on each change and clock tick; build only the open
  // contact page's if a long history makes that slow.
  const chats = derived(
    [read, deps.clock] as const,
    ({ sources, book, contacts, feed, items }, now): EngineChats => {
      const people = chatPeople(book, items, sources.requests)
      const loaded = sources.requestsLoaded !== false
      const postOf = postsOf(sources.operations)
      return {
        byTag: Object.fromEntries(
          [...people].map(([tag, person]) => [
            tag,
            chatLines(feed, sources.requests, person, now, postOf),
          ]),
        ),
        // As the web's inbox: without the contacts a contact's request would list, and without the
        // requests' payments a paid one would.
        nonContact:
          contacts && loaded
            ? nonContactInbox(sources.requests, contacts, now).map(({ id, contactTag }) => ({
                id,
                tag: contactTag,
              }))
            : [],
        complete: feed.hydrated && loaded,
      }
    },
    sameJson,
  )

  // The feed lists a contact's request only once the contacts are read, and never one from
  // someone outside them, as the web's Activity. Without the requests' payments, a paid one
  // would list.
  const asks = derived(
    [selected],
    ({ sources, feed }): ContactAsk[] =>
      sources.requestsLoaded === false
        ? []
        : feed.items
            .flatMap((item): ContactAsk[] => {
              if (item.kind !== "request" || item.role !== "incoming") return []
              const { contactTag: tag, note } = item.request
              return [
                {
                  id: item.id,
                  tag,
                  amount: usdCents(item.amount),
                  ...(note && { note }),
                  ts: item.ts,
                },
              ]
            })
            .sort((a, b) => b.ts - a.ts),
    sameJson,
  )

  const asked = derived(
    [selected],
    ({ sources }): string[] | undefined =>
      sources.requestsLoaded === false
        ? undefined
        : sources.requests
            .filter((r) => r.direction === "incoming" && r.status === "pending")
            .map(({ id }) => id),
    sameJson,
  )

  return {
    list,
    chats,
    asks,
    asked,
    madeLink(id) {
      const item = selected.get().feed.items.find((i) => i.kind === "link" && i.id === id)
      return item?.kind === "link" ? item.link : undefined
    },
    arriving: derived([selected], ({ feed }) => feed.arriving, sameArriving),
  }
}

/** A split's row: what its unpaid shares add up to, unsigned, under its note. */
const splitRow = (entry: SplitEntry): ActivityItem => ({
  id: entry.id,
  ts: entry.ts,
  direction: entry.direction,
  pending: entry.pending,
  title: entry.note || splitCopy.untitled,
  amount: usdCents(entry.amount),
  kind: "split",
  index: entry.index,
  ...(entry.count !== undefined && { count: entry.count, paidCount: entry.paidCount ?? 0 }),
  ...(entry.going && { going: entry.going }),
})

/** `items` without the share requests `listed` folds, and with a row for each split it lists. */
export function withSplitRows(
  items: readonly ActivityItem[],
  listed: readonly ListedItem[],
): ActivityItem[] {
  const kept = new Set(listed.map((item) => item.id))
  return [
    ...items.filter((item) => kept.has(item.id)),
    ...listed.flatMap((item) => (item.kind === "split" ? [splitRow(item)] : [])),
  ].sort((a, b) => b.ts - a.ts)
}

const tagOf = (value: string | undefined) => (value ? normalizeTag(value) ?? undefined : undefined)

/** The L1 transfer that funded a deposit, where its chain has an explorer. */
function fundingTx(record: SipaDeposit): Pick<ActivityItem, "tx"> {
  const hash = record.fundingTxHash
  const url = hash && l1TxUrl(record.l1ChainId, hash)
  return hash && url ? { tx: { hash, url } } : {}
}

/** The wallet that sent a deposit, as the web names it. None for an address nobody funded. */
function depositWallet(
  item: Extract<FeedItem, { kind: "deposit" }>,
  readsFills: boolean,
): string | undefined {
  const { record, bridgeIn } = item
  return record.phase === "resolved"
    ? undefined
    : depositSender(record, bridgeIn, readsFills)?.address
}

/** The Ethereum wallets the activity names: who sent each deposit, and each withdrawal's recipient. */
function activityWallets(items: readonly FeedItem[], readsFills: boolean): string[] {
  const wallets = items.flatMap((item) => {
    if (item.kind === "deposit") return depositWallet(item, readsFills) ?? []
    // As the activity: the page lists only plain withdrawals.
    if (item.kind === "withdrawal" && !item.intent) return item.record.recipient
    return []
  })
  return [...new Set(wallets.map((w) => w.toLowerCase()))].sort()
}

/** Who a transfer went to or came from, as the web wallet's rows name them. */
function counterpartyOf(item: Extract<FeedItem, { kind: "tx" }>): Counterparty {
  const tx = item.tx as TokenTransaction
  const other = item.direction === "out" ? tx.to : tx.from
  if (item.direction === "in" && isZeroAddress(other)) return {}
  const address =
    (item.direction === "out" ? tx.recipientL2Address : tx.senderL2Address) ??
    (other && validateAddress(other) ? other : undefined)
  const tag =
    tagOf(item.contact?.tag) ??
    tagOf(item.direction === "out" ? tx.toTag : undefined) ??
    (other && !validateAddress(other) ? tagOf(other) : undefined)
  return { ...(tag && { tag }), ...(address && { address }) }
}

/** The feed's items the page has sources for, as the app lists them, newest first. */
export function activityItems(
  items: readonly FeedItem[],
  txUrl: (hash: string) => string,
  /**
   * The rows that hold the receive that paid a request link, and the contacts that name its payer
   * and a withdrawal's wallet.
   */
  paidBy: { rows: readonly Transaction[]; contacts: readonly ContactRow[] } = {
    rows: [],
    contacts: [],
  },
  /** Maps a made link's stored full link to its `url`. `openActivity` gives its short link. */
  shareUrl: (stored: string) => string = (stored) => stored,
  /** The web wallet, which recovers a deposit no sweep can move. */
  webWallet?: string,
  /** Each holding's price by id, which values a Savings move's shares. */
  holdingPrices: ReadonlyMap<string, HoldingPrice> = new Map(),
  /** Whether the page reads bridge fills, and the ENS names of the wallets the activity names. */
  wallets: { readsFills: boolean; names: WalletNames } = { readsFills: false, names: {} },
  /** What a Savings move's time left is counted from. */
  moves: Omit<MoveRowContext, "webWallet"> = {},
  postOf: PostOf = () => undefined,
  /** What an open request's payer says they paid another way. */
  claimed: (request: PaymentRequest) => RequestClaim | undefined = () => undefined,
): ActivityItem[] {
  const listed = items.flatMap((item): ActivityItem[] => {
    const base = { id: item.id, ts: item.ts, direction: item.direction, pending: item.pending }
    const onChain = (hash: string | undefined) => (hash ? { tx: { hash, url: txUrl(hash) } } : {})
    const noted = (note: string | undefined) => (note ? { note } : {})
    const labeled = (label: string | undefined) => (label ? { label } : {})
    const failed = (error: string | undefined) => (error ? { error } : {})
    switch (item.kind) {
      case "tx": {
        const row = txRow(item)
        const shared = {
          ...base,
          title: row.counterparty,
          amount: row.amount,
          ...labeled(row.statusLabel),
          ...onChain(row.txHash),
          ...noted(row.note),
          ...failed(row.error),
          state: row.status,
        }
        if (item.link) return [{ ...shared, kind: "paylink", created: false }]
        return [{ ...shared, kind: "transfer", counterparty: counterpartyOf(item) }]
      }
      case "link": {
        const row = linkRow(item)
        return [
          {
            ...base,
            title: row.counterparty,
            amount: row.amount,
            ...labeled(row.statusLabel),
            ...onChain(row.txHash),
            ...noted(row.note),
            ...failed(row.error),
            kind: "paylink",
            state: row.status,
            created: true,
            ...(row.canShare && row.paylink && { url: shareUrl(row.paylink) }),
            ...(item.link.untilClaimable !== undefined && {
              claimableUntil: item.link.untilClaimable,
            }),
            ...(item.creatorAction === "cancel" && { cancellable: true as const }),
          },
        ]
      }
      case "deposit": {
        const { record, tag } = item
        const row = depositRow(item, recordDecimals(record))
        const from = depositWallet(item, wallets.readsFills)
        return [
          {
            ...base,
            title: tag ? fmt(copy.counterparty.tag, { tag }) : copy.counterparty.deposit,
            amount: row.amount,
            ...labeled(row.statusLabel),
            ...fundingTx(record),
            kind: "deposit",
            ...(from && { from }),
            ...(tag && { tag }),
            // A direct deposit's key is no L1 address, and no sweep ever runs for it. The message
            // secret is half the recovery key, so without it the web can't recover the deposit yet.
            ...(record.phase === "recoverable" &&
              !record.direct &&
              webWallet && {
                recovery: record.messageSecret
                  ? { address: record.sipaAddress, url: webWallet }
                  : ({ pending: true } as const),
              }),
          },
        ]
      }
      case "withdrawal": {
        // The page sends only plain withdrawals. The web's other burns list there.
        if (item.intent) return []
        const { record } = item
        const to = record.recipient.toLowerCase()
        const saved = paidBy.contacts.find(
          (c) =>
            c.addressKind === "ethereum-l1" &&
            c.address.toLowerCase() === to &&
            isUserLabel(c.name),
        )
        return [
          {
            ...base,
            // When it was sent, then when its burn was mined, not when the release lands.
            ts: record.minedAt ?? record.startTime,
            title:
              saved?.name ??
              record.recipientAlias ??
              wallets.names[to] ??
              shortenAddressSm(record.recipient),
            amount: `-${usdFigure(record.amount)}`,
            ...labeled(WITHDRAWAL_PHASE_COPY[record.phase].pill),
            ...onChain(record.l2TxHash),
            kind: "withdrawal",
            // An escrow that needs recovery waits on the web wallet, not on the chain.
            ...(record.phase === "recoverable" && { pending: false }),
            state:
              record.phase === "done"
                ? "success"
                : record.phase === "failed" ||
                  record.phase === "recovered" ||
                  record.phase === "recoverable"
                ? "failed"
                : "pending",
            address: record.recipient,
            ...(record.bridgeOut && { network: record.bridgeOut.chainName }),
            coin: record.stablecoinPayout?.output ?? record.swapOutput ?? "DAI",
          },
        ]
      }
      case "request":
      case "paidLink": {
        // Activity lists the requests the account made. One a contact sent shows in their chat,
        // and in Notifications (`asks`).
        if (item.kind === "request" && item.role === "incoming") return []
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
        const row = requestRow(item)
        const post = item.kind === "request" ? postOf(item.request) : undefined
        const claim = item.kind === "request" ? claimed(item.request) : undefined
        const sending = post === "sending" || post === "failed" ? post : undefined
        return [
          {
            ...base,
            title: row.counterparty,
            amount: row.amount,
            label: sending ? requestCopy.status[sending] : row.statusLabel,
            ...(sending && { post: sending }),
            ...noted(item.request.note),
            kind: "request",
            paid: item.kind === "paidLink",
            link: item.kind === "paidLink" || item.role === "outgoingLink",
            ...(claim && { claim }),
            ...(item.kind === "request" && item.detected && { detected: true as const }),
            ...(item.kind === "request" &&
              item.role === "outgoingContact" && {
                counterparty: {
                  tag: item.contact?.tag ?? item.request.contactTag,
                  ...(item.contact?.tag && { address: item.contact.address }),
                },
              }),
          },
        ]
      }
      case "move":
        return [
          {
            ...base,
            ...savingsMoveRow(item, holdingPrices, { ...moves, webWallet }),
            ...(item.move.withdrawalLocalId && { burn: item.move.withdrawalLocalId }),
            ...onChain(item.burn?.l2TxHash),
          },
        ]
      default:
        return []
    }
  })
  return listed.sort((a, b) => b.ts - a.ts)
}
