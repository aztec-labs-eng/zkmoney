// The split page the app opened last (internal-docs/mobile/README.md, "Splitting a bill"):
// wallet-features' `splitPageView` over the Session's feed, as the web's `useSplitPage` reads it,
// and the web's `openSplitPageFlow` for the page's taps.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  type ContactRow,
  type FeedSources,
  type PayMethod,
  type ReadonlyStore,
  type RecordSet,
  type SplitRecord,
} from "@obsidion/front-core/headless"
import { usdCents } from "@obsidion/wallet-features/money"
import {
  payWayAccount,
  payWayInline,
  payWayName,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import {
  paidPercent,
  shareWhoTitle,
  splitPageView,
  type SplitPageSources,
  type SplitShareRow,
} from "@obsidion/wallet-features/flows/splits/splitPage"
import type {
  SplitPageFlow,
  SplitPageState,
} from "@obsidion/wallet-features/flows/splits/splitPageFlow"
import type {
  EnginePayWayWords,
  EngineSplitPage,
  EngineSplitShareRow,
  SplitPageAction,
} from "../protocol"
import { flowHost } from "./flowHost"

export interface SplitPageDeps {
  records: ReadonlyStore<RecordSet<SplitRecord>>
  feed: ReadonlyStore<FeedSources>
  /** The account's saved ways to pay. */
  methods: ReadonlyStore<readonly PayMethod[]>
  contacts: ReadonlyStore<readonly ContactRow[]>
  /**
   * The web's page flow on split `index`, with the shares whose request didn't reach their payer.
   * It calls `cancelled` once its cancel is saved, while the cancel's publish goes on.
   */
  flow(index: number, unsent: readonly number[], cancelled: () => void): SplitPageFlow
  /** The unsent shares of split `index`, when the form made it on this page. */
  unsent(index: number): readonly number[]
}

export interface SplitPages {
  /** The `splitPage` Store. */
  view: ReadonlyStore<EngineSplitPage | undefined>
  action(params: SplitPageAction): Promise<null>
  close(): void
}

const sourcesOf = (feed: FeedSources, methods: readonly PayMethod[]): SplitPageSources => ({
  requests: feed.requests,
  deposits: feed.deposits.records,
  rows: feed.rows.records,
  methods,
  operations: feed.operations.records,
})

const words = (method: PayMethod): EnginePayWayWords => ({
  kind: method.kind,
  name: payWayName(method),
  inline: payWayInline(method),
  account: payWayAccount(method),
})

/** The same sources, so a feed change the page doesn't read builds no new page. */
const sameSources = (a: SplitPageSources, b: SplitPageSources) =>
  a.requests === b.requests &&
  a.deposits === b.deposits &&
  a.rows === b.rows &&
  a.methods === b.methods &&
  a.operations === b.operations

const usdOf = (record: SplitRecord) => (atomic: bigint) =>
  usdCents({ atomic, decimals: record.token.decimals })

/**
 * Split `index`'s page as the web's split page shows it, with the page flow's `state`. `cancelled`
 * says its cancel was saved here, before the feed reads it.
 */
export function splitPageOf(
  index: number,
  state: SplitPageState,
  cancelled: boolean,
  records: RecordSet<SplitRecord>,
  sources: SplitPageSources,
  contacts: readonly ContactRow[],
): EngineSplitPage {
  const flow = {
    ...(state.url && { url: state.url }),
    ...(state.sheet && { sheet: state.sheet }),
    busy: state.busy,
    ...(state.failed && { failed: state.failed }),
  }
  const record = records.records.find((r) => r.index === index)
  if (!record)
    return {
      index,
      loaded: false,
      ...(records.loaded && { missing: true as const }),
      count: 0,
      paidCount: 0,
      owed: usdCents({ atomic: 0n, decimals: 0 }),
      paid: usdCents({ atomic: 0n, decimals: 0 }),
      paidPercent: 0,
      paidRows: [],
      owing: [],
      openAmounts: [],
      everyonePaid: false,
      cancelled,
      hasWays: false,
      ...flow,
    }
  const usd = usdOf(record)
  const view = splitPageView(record, sources)
  const row = (r: SplitShareRow): EngineSplitShareRow => ({
    share: r.share,
    who: r.who,
    title: shareWhoTitle(r.who, contacts),
    amount: usd(r.amount),
    status: r.status,
    ...(r.via && { via: r.via }),
    ...(r.at !== undefined && { at: r.at }),
    ...(r.method && { method: words(r.method) }),
    ...(state.unsent.includes(r.share) && { unsent: true as const }),
  })
  return {
    index,
    loaded: true,
    ...(record.note && { note: record.note }),
    count: view.count,
    paidCount: view.paidCount,
    owed: usd(view.owed),
    paid: usd(view.paid),
    paidPercent: paidPercent(view.paid, view.owed),
    ...(view.even && record.shares[0] && { each: usd(record.shares[0].amountAtomic) }),
    paidRows: view.paidRows.map(row),
    owing: view.owing.map(row),
    openAmounts: view.openAmounts.map(usd),
    everyonePaid: view.everyonePaid,
    cancelled: cancelled || view.cancelled,
    hasWays: !!record.payDetails?.methods.length,
    ...flow,
  }
}

/** The page of the split the app opened last, until it closes. */
export function openSplitPages(deps: SplitPageDeps): SplitPages {
  const shown = memoryStore<{ index: number; state: SplitPageState; cancelled?: true } | undefined>(
    undefined,
  )
  const sources = derived([deps.feed, deps.methods], sourcesOf, sameSources)
  const host = flowHost<SplitPageState, SplitPageFlow>("split page", () => shown.set(undefined))
  const flowOf = () => host.current()

  return {
    view: derived(
      [shown, deps.records, sources, deps.contacts],
      (page, records, from, contacts) =>
        page && splitPageOf(page.index, page.state, !!page.cancelled, records, from, contacts),
    ),
    async action(params) {
      switch (params.action) {
        case "open": {
          const { index } = params
          const flow: SplitPageFlow = deps.flow(
            index,
            params.created ? deps.unsent(index) : [],
            () => {
              if (host.holds(flow)) shown.update((page) => page && { ...page, cancelled: true })
            },
          )
          host.open(flow, (state) => shown.update((page) => ({ ...page, index, state })))
          break
        }
        case "close":
          host.end()
          break
        case "openConfirm":
          flowOf().openConfirm(params.share)
          break
        case "openCancel":
          flowOf().openCancel()
          break
        case "closeSheet":
          flowOf().close()
          break
        case "confirm":
          await flowOf().confirm()
          break
        case "cancel":
          await flowOf().cancel()
          break
        case "resend":
          await flowOf().resend(params.share)
          break
        default:
          throw new WalletError("invariant", "no such action on a split page")
      }
      return null
    },
    close: () => host.end(),
  }
}
