import {
  bridgeDetailTarget,
  findBridgeItem,
  type Feed,
  type FeedItem,
} from "@obsidion/front-core/headless"
import type { LinkShareRoute } from "../splits/splitLanding"

type RowItem = Extract<FeedItem, { kind: "tx" | "link" }>

export const rowHash = (item: RowItem) => (item.kind === "link" ? item.link.txHash : item.tx.txHash)

export type DetailNotice = { text: string; staleOn?: "success" }

export type DetailTarget =
  | { kind: "tx"; item: RowItem }
  | { kind: "withdrawal"; id: string }
  | { kind: "upgradeBatch"; id: string }
  | { kind: "upgradeRun"; id: string }
  | { kind: "deposit"; address: string }
  | { kind: "savings"; id: string }
  | { kind: "requestLink"; id: string }
  | { kind: "cancelLink"; id: string }
  | { kind: "cancelRequest"; id: string }
  | { kind: "sentRequest"; id: string }
  | { kind: "incomingRequest"; id: string }
  | { kind: "paidRequest"; id: string }
  | { kind: "bridgeIn"; id: string }

export interface RouterState extends Partial<LinkShareRoute> {
  openTxHash?: string
  openTxRow?: string
  openPaylink?: string
  openWithdrawalId?: string
  openDepositAddress?: string
  openUpgradeRun?: string
  openRequestId?: string
  openBridgeIn?: string
  openPasskeys?: true
  notice?: string
  noticeStaleOn?: "success"
}

export type RoutedSheet = { detail: DetailTarget; notice?: DetailNotice }

export function routedDetail(feed: Feed, state: RouterState | null): RoutedSheet | undefined {
  if (!state) return undefined
  const { openTxHash, openTxRow, openPaylink, openWithdrawalId, openDepositAddress } = state
  const { openUpgradeRun, openRequestId, openBridgeIn, notice: text } = state
  const notice = text ? { text, staleOn: state.noticeStaleOn } : undefined
  if (openTxHash || openPaylink) {
    const rows = feed.items.filter((i): i is RowItem => i.kind === "tx" || i.kind === "link")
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
