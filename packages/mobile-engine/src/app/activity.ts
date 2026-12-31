// The account's activity: the Session's feed, in the web wallet's words for each row.
import type { Network } from "@obsidion/core/constants"
import {
  buildRequestShareUrl,
  chainSeconds,
  depositSender,
  derived,
  fulfillingReceive,
  isZeroAddress,
  l1TxUrl,
  liveStore,
  isUserLabel,
  l2ExplorerTxEffectsBase,
  nonContactInbox,
  normalizeTag,
  payerForPaidLink,
  savingsMoveEta,
  selectContactDirectory,
  selectFeed,
  validateAddress,
  type ChainClock,
  type ContactRow,
  type Contacts,
  type EnsNames,
  type Feed,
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
import entryCopy from "@obsidion/wallet-features/activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import copy from "@obsidion/wallet-features/activityRow.copy"
import { fmt } from "@obsidion/wallet-features/fmt"
import { usdCents } from "@obsidion/wallet-features/money"
import { shortenAddressSm } from "@obsidion/wallet-features/shortenAddr"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import { withdrawalHeroAmount } from "@obsidion/wallet-features/flows/withdraw/withdrawalHeroAmount"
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
import {
  entryRow,
  entryWords,
  moveWords,
  rowFigure,
  type WordsContext,
} from "@obsidion/wallet-features/flows/activity/entryWords"
import { activityStatus, activityType } from "@obsidion/wallet-features/flows/activity/activityView"
import { paidLinkFace } from "@obsidion/wallet-features/flows/activity/paidLinkFace"
import type { ClaimSources } from "@obsidion/wallet-features/flows/notifications/notificationText"
import {
  isOutstandingLink,
  isUnsettled,
} from "@obsidion/wallet-features/flows/paylink/unclaimedLink"
import {
  movesInvesting,
  NO_INVESTING_ASSETS,
  type InvestingAssets,
} from "@obsidion/wallet-features/flows/invest/investAsset"
import type { VaultFaces } from "@obsidion/wallet-features/flows/savings/vaultFaces"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import {
  depositUnit,
  withdrawalUnit,
  type AssetUnits,
} from "@obsidion/wallet-features/flows/token/assetUnits"
import type {
  ActivityEntry,
  ActivityItem,
  ActivityRowWords,
  Counterparty,
  EngineActivity,
  EngineChats,
  ReceivedRequest,
  Unsent,
} from "../protocol"
import { chatLines, chatPeople } from "./chats"
import { recordDecimals } from "./deposits"
import { walletNames, type WalletNames } from "./ensNames"
import type { ContactAsk } from "./requestNotices"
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
  /** The investing assets' symbols, which an investing asset's deposit or withdrawal counts in. */
  units: ReadonlyStore<AssetUnits | undefined>
  /** The investing assets, which tell what moves Investments from what moves Wallet. */
  investing: ReadonlyStore<InvestingAssets>
  /** Savings' vaults, which name and draw its moves' rows. */
  vaults: ReadonlyStore<VaultFaces>
  /** Who the account's requests ask, and the ways it can be paid outside, which name a paid link. */
  claims: ReadonlyStore<ClaimSources>
  /** A bridge chain's name from the profile; empty for a chain it does not list. */
  chainName(chainId: number): string
  /** A rotated wallet's previous account, whose deposits and moves the feed tells apart. */
  previousAccount: ReadonlyStore<string | undefined>
}

export interface AccountActivity {
  list: ReadonlyStore<EngineActivity>
  /** Each person's chat, which the web's contact page builds from the same feed. */
  chats: ReadonlyStore<EngineChats>
  /** The open requests the account's contacts sent it and their reminders, newest first. */
  asks: ReadonlyStore<ContactAsk[]>
  /**
   * The notice ids of every open request someone sent the account, from a contact or not, and of its
   * latest reminder, once the requests are read. The bell keeps its marks for these.
   */
  asked: ReadonlyStore<string[] | undefined>
  /** The paylink this account made that `list` names `id`. */
  madeLink(id: string): PaylinkRecord | undefined
  /** What the CSV export reads of the feed. */
  csvSources(): Pick<Feed, "csv" | "savingsCsv">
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

/** A reminder's notice id, which carries its time, so a newer reminder is a new notice. */
const reminderId = (requestId: string, remindedAt: number) => `${requestId}:reminder:${remindedAt}`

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
  /** The link to share again: the short one its first hand-out published, else the full one. */
  const requestUrl = (request: PaymentRequest) =>
    request.shortLink ??
    buildRequestShareUrl(request, deps.tag ?? "", deps.links.requestOrigin(deps.network)) ??
    undefined
  const read = derived(
    [
      selected,
      names,
      deps.moveTiming,
      deps.clock,
      deps.units,
      deps.vaults,
      deps.claims,
      deps.investing,
    ] as const,
    (selection, ensNames, timing, now, units, vaults, claims, investing) => {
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
        units,
        { vaults, claims, chainName: deps.chainName, requestUrl, investing },
      )
      const received =
        selection.contacts && sources.requestsLoaded !== false
          ? feed.items.flatMap((item) =>
              item.kind === "request" && item.role === "incoming" ? [receivedRequest(item)] : [],
            )
          : undefined
      return { ...selection, items, received, ensNames, investing }
    },
  )
  const plain = ({
    feed,
    items,
    received,
    ensNames,
    investing,
  }: ReturnType<typeof read.get>): EngineActivity => ({
    items,
    ...(received && { received }),
    ...(investing.status !== "ready" && { investing: investing.status }),
    ...(feed.requestsUnavailable && { requestsUnavailable: true }),
    ...(Object.keys(ensNames).length > 0 && { ensNames }),
    complete: feed.hydrated,
  })
  // As the web's Activity, a split's unpaid share requests list as one row. Chats keep each one.
  // A liveStore owns `cancels` and subscribes to `seconds` only while a cancelled row folds,
  // avoiding re-entrant store writes inside a `derived` compute.
  const list: ReadonlyStore<EngineActivity> = !deps.splits
    ? derived([read], plain, sameJson)
    : (() => {
        const splitStore = deps.splits
        let cancels = NO_SPLIT_CANCELS
        const compute = (tick?: number): EngineActivity => {
          const current = read.get()
          const { sources, feed, items } = current
          const splits = splitStore.get().records
          const next = withCancellingSplits(
            withSplitEntries(feed.items, splits),
            splits,
            sources.operations.records,
            cancels,
            tick ?? deps.now(),
          )
          cancels = next.seen
          return { ...plain(current), items: withSplitRows(items, next.listed) }
        }
        let last = compute()
        return liveStore(last, {
          whileSubscribed(set) {
            let active = true
            let watchingClock = false
            let offClock: (() => void) | undefined
            const stopClock = () => {
              watchingClock = false
              const off = offClock
              offClock = undefined
              off?.()
            }
            const sync = (tick?: number) => {
              const value = compute(tick)
              const folding = Object.keys(cancels.folding).length > 0
              if (!sameJson(last, value)) {
                last = value
                set(value)
              }
              if (folding && !watchingClock && active) {
                watchingClock = true
                const off = deps.seconds.subscribe(() => sync(deps.seconds.get()))
                if (watchingClock && active) offClock = off
                else off()
              } else if (!folding && watchingClock) {
                stopClock()
              }
            }
            const offRead = read.subscribe(() => sync())
            const offSplits = splitStore.subscribe(() => sync())
            sync()
            return () => {
              active = false
              offRead()
              offSplits()
              stopClock()
            }
          },
        })
      })()
  // ponytail: every chat is built again on each change and clock tick; build only the open
  // contact page's if a long history makes that slow.
  const chats = derived(
    [read, deps.clock] as const,
    ({ sources, book, contacts, feed, items }, now): EngineChats => {
      const people = chatPeople(book, items, sources.requests)
      const loaded = sources.requestsLoaded !== false
      return {
        byTag: Object.fromEntries(
          [...people].map(([tag, person]) => [tag, chatLines(feed, sources.requests, person, now)]),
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
              const { contactTag: tag, note, remindedAt } = item.request
              const ask = {
                requestId: item.id,
                tag,
                amount: usdCents(item.amount),
                ...(note && { note }),
              }
              return [
                { ...ask, id: item.id, ts: item.ts },
                ...(remindedAt
                  ? [
                      {
                        ...ask,
                        id: reminderId(item.id, remindedAt),
                        reminder: true as const,
                        ts: remindedAt,
                      },
                    ]
                  : []),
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
            .flatMap(({ id, remindedAt }) =>
              remindedAt ? [id, reminderId(id, remindedAt)] : [id],
            ),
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
    csvSources: () => selected.get().feed,
    arriving: derived([selected], ({ feed }) => feed.arriving, sameArriving),
  }
}

/** A split's row: what its unpaid shares add up to, unsigned, under its note. */
function splitRow(entry: SplitEntry): ActivityEntry {
  const title = entry.note || splitCopy.untitled
  const amount = usdCents(entry.amount)
  const counts = entry.count !== undefined && {
    count: entry.count,
    paidCount: entry.paidCount ?? 0,
  }
  return {
    id: entry.id,
    ts: entry.ts,
    direction: entry.direction,
    pending: entry.pending,
    title,
    amount,
    kind: "split",
    index: entry.index,
    ...counts,
    ...(entry.going && { going: entry.going }),
    filed: { status: "inProgress" },
    listedOn: "requests",
    row: {
      title,
      lead: counts ? fmt(splitCopy.paidCount, { paid: counts.paidCount, count: counts.count }) : "",
      timed: true,
      amount,
      tone: "out",
      icon: "link",
    },
  }
}

/** `items` without the share requests `listed` folds, and with a row for each split it lists. */
function withSplitRows(
  items: readonly ActivityEntry[],
  listed: readonly ListedItem[],
): ActivityEntry[] {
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

const unsentOf = (failed: boolean, closed: boolean): { unsent?: Unsent } =>
  failed ? { unsent: closed ? "closed" : "failed" } : {}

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

/** What the rows' words read besides the feed. */
export interface RowSources {
  vaults: VaultFaces
  claims?: ClaimSources
  chainName(chainId: number): string
  /** The link an unpaid request link shares. */
  requestUrl?(request: PaymentRequest): string | undefined
  /** None until given: nothing then files under Investments. */
  investing?: InvestingAssets
}

/**
 * An open request's row, as the web's Requests page draws it: a link by its note, a request to a
 * contact by their name. Nothing has moved yet, so its figure is unsigned, and quiet when it asks
 * for any amount.
 */
function requestWords(item: Extract<FeedItem, { kind: "request" }>): ActivityRowWords {
  const { counterparty, statusLabel, amount } = requestRow(item)
  const note = item.request.note?.trim()
  const link = item.role === "outgoingLink"
  return {
    title: (link && note) || counterparty,
    lead: link ? statusLabel : note || entryCopy.youAsked,
    timed: true,
    amount: unsigned(rowFigure(amount)),
    tone: link && item.amount.atomic === 0n ? "muted" : "out",
    icon: link ? "link" : "arrow-down-left",
    ...(!link && { person: counterparty }),
  }
}

const unsigned = (figure: string) => figure.replace(/^[+-]/, "")

/** A link that still holds its money, as the web's Paylinks page draws it: by its note, unsigned. */
function paylinkWords(item: Extract<FeedItem, { kind: "link" }>): ActivityRowWords {
  const { statusLabel, amount } = linkRow(item)
  return {
    title: item.link.memo?.trim() || entryCopy.title.paylink,
    lead: statusLabel ?? "",
    timed: true,
    amount: unsigned(rowFigure(amount)),
    tone: "out",
    icon: "link",
  }
}

/** The page that lists an item until it settles, as the web's Activity leaves it out till then. */
function listedOn(item: FeedItem): Pick<ActivityEntry, "listedOn"> {
  if (!isUnsettled(item)) return {}
  if (item.kind === "request") return { listedOn: "requests" }
  return { listedOn: isOutstandingLink(item) ? "paylinks" : "nowhere" }
}

/** A contact's open request, as the web's Requests page draws one made to you. */
function receivedRequest(item: Extract<FeedItem, { kind: "request" }>): ReceivedRequest {
  const { counterparty, statusLabel, amount } = requestRow(item)
  return {
    id: item.id,
    ts: item.ts,
    tag: item.request.contactTag,
    row: {
      title: counterparty,
      lead: entryCopy.askedYou,
      timed: true,
      amount: unsigned(rowFigure(amount)),
      tone: "out",
      icon: "arrow-up-right",
      person: counterparty,
      badge: { state: "waiting", label: statusLabel },
    },
  }
}

/** What Activity's filters read of an item, as the web's `activityType` and `activityStatus` file it. */
function filed(
  item: FeedItem,
  investing: InvestingAssets = NO_INVESTING_ASSETS,
): ActivityEntry["filed"] {
  const type = activityType(item)
  const vaults = item.kind === "move" ? [item.move.holdingId, item.move.intoHoldingId] : []
  return {
    ...(type && { type }),
    status: activityStatus(item),
    ...(investing.status === "ready" &&
      movesInvesting(item, investing.assets) && { invests: true as const }),
    ...(vaults.length > 0 && { vaults: vaults.filter((id) => id !== undefined) }),
  }
}

/** A Savings move's arrow: the way its money moves the account whose row it is. */
const moveArrow = (into: boolean) => (into ? "arrow-down-left" : "arrow-up-right")

/**
 * An item's row in the web's words, and a move's as the web's Savings page lists it, unsigned. A
 * move's tile keeps the arrow its sheet shows, where the web's shows the vault's coin.
 */
function rowsOf(item: FeedItem, words: WordsContext): Pick<ActivityEntry, "row" | "savingsRow"> {
  if (item.kind === "request") return { row: requestWords(item) }
  if (item.kind === "link" && isOutstandingLink(item)) return { row: paylinkWords(item) }
  const row = entryRow(item, entryWords(item, words))
  if (item.kind !== "move") return { row }
  const savings = moveWords(item, "savings", words)
  const icon = moveArrow(item.direction === "in")
  const { intoHoldingId, direction } = item.move
  return {
    row: { ...row, icon },
    savingsRow: {
      ...entryRow(item, { ...savings, amount: unsigned(savings.amount) }),
      icon: intoHoldingId === undefined ? moveArrow(direction === "in") : icon,
    },
  }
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
  /** The investing assets' symbols: a deposit or withdrawal of one reads in its units. */
  units?: AssetUnits,
  sources: RowSources = { vaults: new Map(), chainName: () => "" },
): ActivityEntry[] {
  const savedWallet = (address: string) =>
    paidBy.contacts.find(
      (c) =>
        c.addressKind === "ethereum-l1" &&
        c.address.toLowerCase() === address.toLowerCase() &&
        isUserLabel(c.name),
    )?.name
  const wordsFor = (item: FeedItem): WordsContext => {
    const { timing, now = Date.now() } = moves
    const recipient = item.kind === "withdrawal" ? item.record.recipient.toLowerCase() : undefined
    const ensName = recipient && wallets.names[recipient]
    return {
      host: {
        chainName: sources.chainName,
        movePrice: (id) => (id === undefined ? undefined : holdingPrices.get(id)),
        upgradePricing: { settled: false },
        depositDecimals: () => (item.kind === "deposit" ? recordDecimals(item.record) : undefined),
        depositUnit: (record) => depositUnit(units, record),
        withdrawalUnit: (record) => withdrawalUnit(units, record),
        savingsEta: (move, burn) => timing && savingsMoveEta(move, burn, timing, now),
      },
      // The page lists no upgrade, so nothing reads its account or its pricing.
      upgradeAccount: () => "main",
      vaults: sources.vaults,
      contacts: paidBy.contacts,
      ...(ensName && { ensName }),
      paidLink: (request) =>
        paidLinkFace(
          request,
          paidBy.rows,
          sources.claims ?? { methods: [], splits: [], contacts: paidBy.contacts },
        ),
    }
  }
  /**
   * The item with its wallet as its sheet names it: a withdrawal's by the name it is saved under
   * now, over the one it was sent with, and a deposit's sender, never a bridge's relayer.
   */
  const renamed = (item: FeedItem): FeedItem => {
    if (item.kind === "deposit") {
      const walletAddress = depositWallet(item, wallets.readsFills)
      return { ...item, record: { ...item.record, walletAddress, fundingFromAddress: undefined } }
    }
    const saved = item.kind === "withdrawal" && savedWallet(item.record.recipient)
    return saved ? { ...item, record: { ...item.record, recipientAlias: saved } } : item
  }
  const itemsOf = (item: FeedItem): ActivityItem[] => {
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
          ...unsentOf(
            row.status === "failed" && item.direction === "out" && !item.link,
            item.tx.failure?.code === "tx.interrupted",
          ),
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
            ...unsentOf(row.status === "failed", item.op?.cause === "interrupted"),
            ...(item.op && { operationId: item.op.operationId }),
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
        const row = depositRow(item, recordDecimals(record), depositUnit(units, record))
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
        const unit = withdrawalUnit(units, record)
        const to = record.recipient.toLowerCase()
        return [
          {
            ...base,
            // When it was sent, then when its burn was mined, not when the release lands.
            ts: record.minedAt ?? record.startTime,
            title:
              savedWallet(to) ??
              record.recipientAlias ??
              wallets.names[to] ??
              shortenAddressSm(record.recipient),
            amount: withdrawalHeroAmount(record, undefined, unit),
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
            ...unsentOf(
              record.phase === "failed",
              record.failure?.code === "withdrawal.interrupted",
            ),
            ...(record.operationId && { operationId: record.operationId }),
            address: record.recipient,
            ...(record.bridgeOut && { network: record.bridgeOut.chainName }),
            coin: record.stablecoinPayout?.output ?? record.swapOutput ?? unit ?? "DAI",
            ...(unit && { invest: { symbol: unit, amount: record.amount } }),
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
        const url = sources.requestUrl?.(item.request)
        return [
          {
            ...base,
            title: row.counterparty,
            amount: row.amount,
            label: row.statusLabel,
            ...noted(item.request.note),
            kind: "request",
            paid: item.kind === "paidLink",
            link: item.kind === "paidLink" || item.role === "outgoingLink",
            ...(item.kind === "request" && item.detected && { detected: true as const }),
            ...(item.kind === "request" && item.role === "outgoingLink" && url && { url }),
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
            ...(item.burn?.operationId && { operationId: item.burn.operationId }),
            ...onChain(item.burn?.l2TxHash),
          },
        ]
      default:
        return []
    }
  }
  return items
    .flatMap((item) =>
      itemsOf(item).map((listed) => ({
        ...listed,
        ...rowsOf(renamed(item), wordsFor(item)),
        filed: filed(item, sources.investing),
        ...listedOn(item),
      })),
    )
    .sort((a, b) => b.ts - a.ts)
}
