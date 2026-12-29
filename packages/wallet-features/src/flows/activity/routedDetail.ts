/** Where a router deep link into the activity feed lands, once its row is listed. */
import {
  bridgeDetailTarget,
  findBridgeItem,
  type Feed,
  type FeedItem,
} from "@obsidion/front-core/headless"
import type { LinkShareRoute } from "../splits/splitLanding"

/** A transfer or a created link: the items a transaction row shows. */
type RowItem = Extract<FeedItem, { kind: "tx" | "link" }>

/** A transaction row's hash: a created link's, or the transfer's. */
export const rowHash = (item: RowItem) => (item.kind === "link" ? item.link.txHash : item.tx.txHash)

/**
 * The notification text a detail opened with. `staleOn` marks a failure alert: the row status that
 * outdates it, and a withdrawal outdates it in every phase but failed.
 */
export type DetailNotice = { text: string; staleOn?: "success" }

/** The one detail open. Held by id, so it follows its record as the trackers advance it. */
export type DetailTarget =
  | { kind: "tx"; item: RowItem }
  /** A record's localId or a fresh withdrawal's group id. */
  | { kind: "withdrawal"; id: string }
  | { kind: "upgradeBatch"; id: string }
  | { kind: "upgradeRun"; id: string }
  /** `address:index` picks that payment's row, an address alone the address's own. */
  | { kind: "deposit"; address: string }
  | { kind: "savings"; id: string }
  | { kind: "requestLink"; id: string }
  | { kind: "cancelLink"; id: string }
  | { kind: "cancelRequest"; id: string }
  | { kind: "sentRequest"; id: string }
  | { kind: "incomingRequest"; id: string }
  /** A request to the account whose payment was signed: its detail, in place of its pay sheet. */
  | { kind: "paidRequest"; id: string }
  /** A bridge-in from another chain, by origin hash. */
  | { kind: "bridgeIn"; id: string }

/**
 * What a just-created paylink, a tapped notification, or a split's link for a signed-in payer puts
 * in router state.
 */
export interface RouterState extends Partial<LinkShareRoute> {
  openTxHash?: string
  /**
   * A transaction's later transfer, by its item id, opened once that row is listed. `openTxHash`
   * alone opens the first.
   */
  openTxRow?: string
  /** A creator paylink row by its claim URL: the key a row has before its tx hash. */
  openPaylink?: string
  openWithdrawalId?: string
  openDepositAddress?: string
  openUpgradeRun?: string
  /** A request link's id: its share sheet. */
  openRequestId?: string
  /** A bridge-in's origin hash. */
  openBridgeIn?: string
  /** A backup add's notification: the Passkeys sheet, at the add's screen. */
  openPasskeys?: true
  /** Full text of the notification that opened the detail. */
  notice?: string
  noticeStaleOn?: "success"
}

/** The sheet a deep link opens. */
export type RoutedSheet = { detail: DetailTarget; notice?: DetailNotice }

/**
 * The sheet router state asks for, once its row is listed: a tx or link row by hash or claim URL, a
 * bridge row, an upgrade run with the notice's text alone, a request link, and a bridge-in at once.
 */
export function routedDetail(feed: Feed, state: RouterState | null): RoutedSheet | undefined {
  if (!state) return undefined
  const { openTxHash, openTxRow, openPaylink, openWithdrawalId, openDepositAddress } = state
  const { openUpgradeRun, openRequestId, openBridgeIn, notice: text } = state
  const notice = text ? { text, staleOn: state.noticeStaleOn } : undefined
  if (openTxHash || openPaylink) {
    const rows = feed.items.filter((i): i is RowItem => i.kind === "tx" || i.kind === "link")
    // A transaction with several transfers lists a row for each; the first is keyed by the hash.
    const item = openTxRow
      ? rows.find((i) => i.id === openTxRow)
      : openTxHash
      ? rows.find((i) => i.id === openTxHash) ?? rows.find((i) => rowHash(i) === openTxHash)
      : rows.find((i) => i.kind === "link" && i.link.paylink === openPaylink)
    if (item) return { detail: { kind: "tx", item }, notice }
  }
  const hit = findBridgeItem(feed.bridge, { openWithdrawalId, openDepositAddress, openTxHash })
  if (hit) return { detail: bridgeDetailTarget(hit), notice }
  if (openUpgradeRun && feed.upgradeRuns.some((run) => run.run === openUpgradeRun))
    return {
      detail: { kind: "upgradeRun", id: openUpgradeRun },
      notice: text ? { text } : undefined,
    }
  if (openRequestId && feed.csv.requests.some((r) => r.id === openRequestId))
    return { detail: { kind: "requestLink", id: openRequestId }, notice }
  if (openBridgeIn) return { detail: { kind: "bridgeIn", id: openBridgeIn }, notice }
  return undefined
}
