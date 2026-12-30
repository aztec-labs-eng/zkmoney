import type {
  ActivityItem,
  ChatLine,
  EngineChats,
  EngineContact,
  ReceivedRequest,
  RequestNotice,
  SignedInAccount,
  TxState,
} from "@obsidion/mobile-engine/protocol"
import { exactDollars } from "../amount/amount.ts"
import { PROTOCOL, type WalletState } from "../engineClient/engineClient.ts"
import { clock, dayLabel } from "../time/time.ts"
import { copy } from "./demo.copy.ts"
import { withRow } from "./demoRow.ts"

/** The token's decimals, as on every network. */
export const DECIMALS = 18

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** A sample account's address: plainly made up, so nobody takes it for a real one. */
export const sampleAddress = (n: number) => `0xde70${n.toString(16).padStart(60, "0")}`

/** Whole base units of decimal text such as "12.50", or undefined for any other text. */
export function atomicOf(amount: string): bigint | undefined {
  const parts = /^(\d+)(?:\.(\d+))?$/.exec(amount)
  const fraction = parts?.[2] ?? ""
  if (!parts || fraction.length > DECIMALS) return undefined
  return BigInt(`${parts[1]}${fraction.padEnd(DECIMALS, "0")}`)
}

/** Decimal text such as "12.50" in dollars and cents: "$12.50". */
const dollarsOf = (text: string) => exactDollars(String(atomicOf(text)), DECIMALS)

/** A row's figure for decimal text such as "12.50", signed as the page signs it: "-$12.50". */
export const figureOf = (text: string, sign: "+" | "-") => `${sign}${dollarsOf(text)}`

/** Whom a row names, as the web wallet names a saved contact: their rename, else their @tag. */
export const titleOf = (tag: string | undefined) =>
  tag ? copy.names[tag] ?? `@${tag}` : copy.unknownSender

/** A link the demo shows: on a host that resolves nowhere, with no name and no address in it. */
export const demoLink = (kind: "paylink" | "request", id: number) =>
  `${copy.linkOrigin}/${kind}/${id}`

/** Whether a link is one the demo made, which opens nothing. */
export const isDemoLink = (url: string) => url.startsWith(`${copy.linkOrigin}/`)

/** Every payment to this name fails once the node would have it, as a dropped one does. */
export const FAILING_TAG = "unlucky-lou"

/** The demo's own account: an address and a name, and no key. */
export const ACCOUNT: Required<Pick<SignedInAccount, "address" | "tag">> = {
  address: sampleAddress(0),
  tag: copy.tag,
}

/** Who the demo's registry names: the book's five, two more to find, and the one that fails. */
export const PEOPLE: readonly { tag: string; address: string }[] = [
  "ada-lumen",
  "bo-marsh",
  "cleo-park",
  "dmitri-vale",
  "francesca-montgomery",
  "kai-rivers",
  "noor-hollis",
  FAILING_TAG,
].map((tag, i) => ({ tag, address: sampleAddress(i + 1) }))

const person = (tag: string) => PEOPLE.find((p) => p.tag === tag)!

const contact = (tag: string, autoAdded?: true): EngineContact => ({
  tag,
  name: copy.names[tag] ?? tag,
  address: person(tag).address,
  ...(autoAdded && { autoAdded }),
})

/** A sample transfer, `ago` ms before now. No sample item carries a transaction. */
const transfer =
  (
    ago: number,
    direction: "in" | "out",
    value: string,
    state: TxState,
    tag?: string,
    note?: string,
  ) =>
  (now: number, id: number): ActivityItem => ({
    id: `demo-${id}`,
    ts: now - ago,
    direction,
    pending: state === "pending",
    title: titleOf(tag),
    amount: figureOf(value, direction === "in" ? "+" : "-"),
    ...(note && { note }),
    kind: "transfer",
    state,
    ...(state === "failed" && direction === "out" && { unsent: "failed" as const }),
    counterparty: tag ? { tag, address: person(tag).address } : {},
  })

/** A sample paylink this account made, with front-core's words for where it stands. */
const madeLink =
  (ago: number, value: string, label: string, until: number, note?: string) =>
  (now: number, id: number): ActivityItem => ({
    id: `demo-${id}`,
    ts: now - ago,
    direction: "out",
    pending: false,
    title: "Sent via paylink",
    amount: figureOf(value, "-"),
    ...(note && { note }),
    kind: "paylink",
    state: "success",
    created: true,
    label,
    ...(label === "Unclaimed" && { url: demoLink("paylink", 0), cancellable: true as const }),
    claimableUntil: Math.floor((now - ago + until) / 1000),
  })

const { notes } = copy

/**
 * About twenty items, newest first, in every state a row draws, and no deposit. The oldest span
 * several months, for the search's dates.
 */
const SAMPLE_ITEMS = [
  transfer(2 * MINUTE_MS, "in", "40.00", "pending", "dmitri-vale"),
  transfer(9 * MINUTE_MS, "out", "12.50", "pending", "cleo-park", notes.lunch),
  transfer(HOUR_MS, "out", "24.00", "success", "ada-lumen", notes.dinner),
  transfer(3 * HOUR_MS, "in", "150.00", "success", "bo-marsh", notes.rent),
  madeLink(5 * HOUR_MS, "20.00", "Unclaimed", 7 * DAY_MS, notes.coffee),
  transfer(DAY_MS + 2 * HOUR_MS, "out", "75.00", "failed", "francesca-montgomery", notes.books),
  transfer(DAY_MS + 6 * HOUR_MS, "in", "10.00", "success"),
  madeLink(2 * DAY_MS, "50.00", "Claimed", 7 * DAY_MS, notes.birthday),
  (now: number, id: number): ActivityItem => ({
    id: `demo-${id}`,
    ts: now - 3 * DAY_MS,
    direction: "in",
    pending: false,
    title: "Received via paylink",
    amount: figureOf("15.00", "+"),
    note: notes.plants,
    kind: "paylink",
    state: "success",
    created: false,
  }),
  (now: number, id: number): ActivityItem => ({
    id: `demo-${id}`,
    ts: now - 4 * DAY_MS,
    direction: "in",
    pending: false,
    title: "Request link",
    amount: figureOf("45.00", "+"),
    label: "Unpaid",
    note: notes.cab,
    kind: "request",
    paid: false,
    link: true,
    url: demoLink("request", 0),
  }),
  transfer(5 * DAY_MS, "out", "60.00", "success", "bo-marsh", notes.tickets),
  transfer(6 * DAY_MS, "in", "32.00", "success", "ada-lumen"),
  madeLink(9 * DAY_MS, "30.00", "Expired", 7 * DAY_MS),
  madeLink(12 * DAY_MS, "25.00", "Reclaimed", 7 * DAY_MS),
  transfer(14 * DAY_MS, "in", "200.00", "success", "francesca-montgomery", notes.birthday),
  transfer(35 * DAY_MS, "out", "1250.00", "success", "bo-marsh", notes.flat),
  transfer(70 * DAY_MS, "in", "18.75", "success", "cleo-park", notes.lunch),
  transfer(140 * DAY_MS, "out", "5.00", "success", "ada-lumen", notes.coffee),
]

/** The tags of the book's contacts the account last paid or was paid by, newest first. */
export function recentTags(
  items: readonly ActivityItem[],
  all: readonly EngineContact[],
): string[] {
  const inBook = new Set(all.map((c) => c.tag))
  const tags = items.flatMap((item) =>
    item.kind === "transfer" && item.counterparty.tag && inBook.has(item.counterparty.tag)
      ? [item.counterparty.tag]
      : [],
  )
  return [...new Set(tags)]
}

/** A request in the demo's chats: one a contact sent the user, or one the user sent them. */
export interface DemoAsk {
  id: string
  tag: string
  ts: number
  /** Decimal dollars, as an amount field reads them: "18.00". */
  amount: string
  note?: string
  /** The contact asked the user; else the user asked them. */
  incoming: boolean
  status: "open" | "paid" | "declined"
  reminded: boolean
  /** When the contact sent it again as a reminder, for one they asked the user. */
  remindedAt?: number
}

/** The sample requests at `now`: one a contact sent the user and reminded them of, and one the user sent. */
export function demoAsks(now: number): DemoAsk[] {
  return [
    {
      id: "demo-ask-1",
      tag: "cleo-park",
      ts: now - 2 * HOUR_MS,
      amount: "18.00",
      note: copy.notes.tickets,
      incoming: true,
      status: "open",
      reminded: false,
      remindedAt: now - 20 * MINUTE_MS,
    },
    {
      id: "demo-ask-2",
      tag: "bo-marsh",
      ts: now - DAY_MS,
      amount: "9.50",
      note: copy.notes.books,
      incoming: false,
      status: "open",
      reminded: false,
    },
  ]
}

/** The user's own request to a contact, as Requests lists it until it is paid. */
export const sentRequest = ({ id, tag, ts, amount, note }: DemoAsk): ActivityItem => ({
  id,
  ts,
  direction: "in",
  pending: true,
  title: titleOf(tag),
  amount: figureOf(amount, "+"),
  label: copy.chat.owesYou,
  kind: "request",
  paid: false,
  link: false,
  counterparty: { tag, address: person(tag).address },
  ...(note && { note }),
})

/** The open requests contacts sent the user, newest first, as Requests lists them. */
export const receivedRequests = (asks: readonly DemoAsk[]): ReceivedRequest[] =>
  asks
    .filter((ask) => ask.incoming && ask.status === "open")
    .map(({ id, tag, ts, amount }) => ({
      id,
      ts,
      tag,
      row: {
        title: titleOf(tag),
        lead: copy.row.askedYou,
        timed: true,
        amount: dollarsOf(amount),
        tone: "out" as const,
        icon: "arrow-up-right" as const,
        person: titleOf(tag),
        badge: { state: "waiting" as const, label: copy.chat.youOwe },
      },
    }))
    .sort((a, b) => b.ts - a.ts)

/** The demo's requests and reminders the person has seen in Notifications, and the ones they cleared there. */
export interface DemoMarks {
  read: ReadonlySet<string>
  cleared: ReadonlySet<string>
}

/** The open requests contacts sent the user and their reminders, newest first, as the page's bell lists them. */
export function demoNotices(
  asks: readonly DemoAsk[],
  marks: DemoMarks = { read: new Set(), cleared: new Set() },
): RequestNotice[] {
  return asks
    .filter((ask) => ask.incoming && ask.status === "open")
    .flatMap(({ id, tag, amount, note, ts, remindedAt }) => {
      const notice = { requestId: id, tag, amount: dollarsOf(amount), ...(note && { note }) }
      return [
        { ...notice, id, ts },
        ...(remindedAt
          ? [
              {
                ...notice,
                id: `${id}:reminder:${remindedAt}`,
                reminder: true as const,
                ts: remindedAt,
              },
            ]
          : []),
      ]
    })
    .filter(({ id }) => !marks.cleared.has(id))
    .sort((a, b) => b.ts - a.ts)
    .map((notice) => ({ ...notice, read: marks.read.has(notice.id) }))
}

/**
 * The demo's chats, which the page builds with the web's contact chat: each person's transfers and
 * requests, oldest first. The demo has no page, so it draws its own sample bubbles.
 */
export function demoChats(
  items: readonly ActivityItem[],
  asks: readonly DemoAsk[],
  now: number,
): EngineChats {
  const lines: [number, string, ChatLine][] = []
  for (const item of items) {
    if (item.kind !== "transfer" || !item.counterparty.tag) continue
    const right = item.direction === "out"
    const state = item.state === "failed" ? "failed" : item.pending ? "pending" : "done"
    const failed = state === "failed"
    lines.push([
      item.ts,
      item.counterparty.tag,
      {
        id: item.id,
        day: dayLabel(item.ts, now),
        time: state === "done" ? clock(item.ts) : copy.chat[state],
        amount: item.amount,
        ...(item.note && { memo: item.note }),
        side: right ? "right" : "left",
        label: state === "done" ? (right ? copy.chat.sent : copy.chat.received) : copy.chat[state],
        icon: failed
          ? "reply-slash"
          : state === "pending"
          ? "clock-outline"
          : right
          ? "forward"
          : "reply",
        error: failed,
        struck: failed,
        tick: failed ? "none" : state === "pending" ? "sent" : "mined",
        settled: false,
        activity: item.id,
      },
    ])
  }
  for (const ask of asks) {
    const open = ask.status === "open"
    const declined = ask.status === "declined"
    lines.push([
      ask.ts,
      ask.tag,
      {
        id: ask.id,
        day: dayLabel(ask.ts, now),
        time: clock(ask.ts),
        amount: dollarsOf(ask.amount),
        ...(ask.note && { memo: ask.note }),
        side: open && !ask.incoming ? "right" : "left",
        label: open
          ? ask.incoming
            ? copy.chat.youOwe
            : copy.chat.owesYou
          : declined
          ? copy.chat.declined
          : copy.chat.youPaid,
        icon: open ? "clock" : declined ? "reply-slash" : "check",
        error: declined,
        struck: declined,
        tick: "none",
        settled: ask.status === "paid",
        ...(open && {
          request: {
            id: ask.id,
            incoming: ask.incoming,
            amount: ask.amount,
            ...(ask.note && { note: ask.note }),
            reminded: ask.reminded,
          },
        }),
      },
    ])
  }
  const byTag: Record<string, ChatLine[]> = {}
  for (const [, tag, line] of lines.sort((a, b) => a[0] - b[0])) (byTag[tag] ??= []).push(line)
  return { byTag, nonContact: [], complete: true }
}

/**
 * The page's state for the demo account at `now`: open, read and complete, typed as the bridge
 * types it, so a change to the bridge fails this file's typecheck until the demo follows.
 */
export function demoState(now: number): WalletState {
  const asks = demoAsks(now)
  const items = [
    ...SAMPLE_ITEMS.map((item, i) => item(now, i + 1)),
    ...asks.filter((ask) => !ask.incoming).map(sentRequest),
  ]
    .sort((a, b) => b.ts - a.ts)
    .map(withRow)
  const all = [
    contact("ada-lumen"),
    contact("bo-marsh"),
    contact("cleo-park"),
    contact("dmitri-vale", true),
    contact("francesca-montgomery"),
  ]
  return {
    protocol: PROTOCOL,
    build: "demo",
    network: copy.network,
    wallet: "ready",
    store: "memory",
    threads: false,
    prover: "wasm",
    account: {
      ...ACCOUNT,
      openedAt: now,
      balance: {
        atomic: String(atomicOf("1284.50")),
        decimals: DECIMALS,
        symbol: "DAI",
        complete: true,
      },
      activity: { items, received: receivedRequests(asks), complete: true },
      notifications: { items: [], requests: demoNotices(asks) },
      contacts: { all, l1Wallets: [], recent: recentTags(items, all), complete: true },
      savings: {
        shown: false,
        complete: true,
        balance: { atomic: "0", decimals: DECIMALS },
        lines: [],
      },
      // The demo holds no investing asset, so Invest says it is coming, as Savings stays hidden.
      invest: {
        open: false,
        available: false,
        complete: true,
        failed: false,
        total: { atomic: "0", decimals: DECIMALS, complete: true },
        lines: [],
      },
      chats: demoChats(items, asks, now),
    },
    prefs: { hideBalances: false, biometricUnlock: true },
  }
}
