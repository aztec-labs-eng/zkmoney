import { useMemo } from "react"
import {
  ActivityFeedRow,
  GradientInitialAvatar,
  avatarColors,
  type ActivityTileTone,
} from "@obsidion/web-ds"
import { useEnsName, type FeedItem, type MoveItem } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { selectHoldingRows } from "../../../features/savings/holdingRows"
import { holdingFace } from "../../../features/savings/HoldingLineRow/HoldingLineRow"
import { useSavings } from "../../../features/savings/useSavings"
import moveRowCopy from "../../../features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import { rowTimestamp } from "../../format"
import { useRequestRow, useRowBehavior, type Of } from "../ActivityRow/ActivityRow"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import rowCopy from "../ActivityRow.copy"
import {
  activityStatus,
  activityType,
  type ActivityType,
} from "../../../features/activity/activityView"
import { CoinIcon } from "../../CoinIcon/CoinIcon"
import { ICONS } from "../../CoinIcon/coinIcons"
import { usePhoneLayout } from "../../usePhoneLayout"
import {
  entryLine,
  entryWords,
  moveWords,
  rowFigure,
  rowTitle,
  type EntryWords,
  type VaultFace,
  type VaultFaces,
} from "./entryWords"
import copy from "./ActivityFeedEntry.copy"

export type { VaultFace, VaultFaces } from "./entryWords"

/** Savings' vaults, named as the Savings page names them. */
export function useVaults(): readonly ({ id: string } & VaultFace)[] {
  const savings = useSavings()
  const { holdingCopy } = useSession().page.config
  return useMemo(
    () =>
      selectHoldingRows(savings, holdingCopy).map((row) => ({
        id: row.id,
        name: holdingFace(row).title,
        coin: row.symbol === undefined ? undefined : ICONS[row.symbol],
      })),
    [savings, holdingCopy],
  )
}

export function useVaultFaces(): VaultFaces {
  const vaults = useVaults()
  return useMemo(() => new Map(vaults.map((v) => [v.id, v])), [vaults])
}

const TILE: Record<ActivityType, { icon: string; tone: ActivityTileTone }> = {
  sent: { icon: "arrow-right-up-line", tone: "out" },
  received: { icon: "arrow-left-down-line", tone: "in" },
  deposits: { icon: "arrow-down-line", tone: "in" },
  withdrawals: { icon: "expand-right-line", tone: "out" },
  moves: { icon: "arrow-left-right-fill", tone: "move" },
}

function useWords(item: FeedItem, vaults: VaultFaces): EntryWords {
  const host = useActivityHost()
  const { page } = useSession()
  const recipient = item.kind === "withdrawal" ? item.record.recipient : undefined
  const ensName = useEnsName(recipient, page.chain.ensName)
  return entryWords(item, { host, config: page.config, ensName: ensName ?? undefined, vaults })
}

/** Each kind's button name, as the feed's rows have always named it. */
const ARIA: Record<FeedItem["kind"], string> = {
  tx: rowCopy.aria.transaction,
  link: rowCopy.aria.transaction,
  paidLink: rowCopy.aria.requestLink,
  request: rowCopy.aria.request,
  withdrawal: rowCopy.aria.withdrawal,
  withdrawalGroup: rowCopy.aria.withdrawal,
  oldVersionWithdrawal: rowCopy.aria.oldVersionWithdrawal,
  upgrade: rowCopy.aria.upgrade,
  deposit: rowCopy.aria.deposit,
  bridgeIn: rowCopy.aria.bridgeIn,
  move: moveRowCopy.open,
  tagPurchase: rowCopy.aria.tagPurchase,
  registration: rowCopy.aria.registration,
}

function Entry({ item, words, type }: { item: FeedItem; words: EntryWords; type: ActivityType }) {
  const { open, actions } = useRowBehavior(item)
  const phone = usePhoneLayout()
  const status = activityStatus(item)
  const tile = TILE[type]
  const inline = !phone && actions.length > 0 ? actions : undefined
  return (
    <ActivityFeedRow
      title={words.title}
      subtitle={entryLine(words, status, item.ts)}
      amount={words.amount}
      amountTone={
        status === "failed"
          ? "failed"
          : words.sweep
          ? "in"
          : words.neutral
          ? "out"
          : status === "inProgress"
          ? "muted"
          : words.amount.startsWith("+")
          ? "in"
          : "out"
      }
      icon={tile.icon}
      tone={words.sweep ? "wait" : tile.tone}
      leading={words.coin ? <CoinIcon token={{ icon: words.coin }} size={44} /> : undefined}
      badge={
        status === "failed"
          ? "failed"
          : words.sweep
          ? "waiting"
          : status === "inProgress"
          ? "progress"
          : undefined
      }
      badgeLabel={
        status === "failed"
          ? copy.status.failed
          : words.sweep
          ? copy.status.sweepNeeded
          : status === "inProgress"
          ? copy.status.inProgress
          : undefined
      }
      actions={inline ? [] : actions}
      trailingActions={inline}
      onClick={open}
      ariaLabel={ARIA[item.kind]}
    />
  )
}

/** One entry of Main's feed, in the Activity page's row. */
export function ActivityFeedEntry({ item, vaults }: { item: FeedItem; vaults: VaultFaces }) {
  const words = useWords(item, vaults)
  return <Entry item={item} words={words} type={activityType(item) ?? "received"} />
}

/** One Savings move, as the Savings account sees it. */
export function SavingsFeedEntry({ item, vaults }: { item: MoveItem; vaults: VaultFaces }) {
  const host = useActivityHost()
  const words = moveWords(item, "savings", { host, vaults })
  return <Entry item={item} words={{ ...words, amount: rowFigure(words.amount) }} type="moves" />
}

/**
 * An unpaid request on the Requests page, with its actions under it. `inline` puts them at the
 * row's end beside the amount on desktop, as Wallet's Activity list.
 */
export function RequestFeedEntry({ item, inline = false }: { item: Of<"request">; inline?: boolean }) {
  const { open, actions, link, tag, counterparty, status, amount } = useRequestRow(item)
  const phone = usePhoneLayout()
  const trailing = inline && !phone
  return (
    <ActivityFeedRow
      title={rowTitle(counterparty)}
      subtitle={fmt(copy.withTime, {
        status: link
          ? status
          : fmt(copy.withTime, { status: rowCopy.badge.requested, time: status }),
        time: rowTimestamp(item.ts),
      })}
      amount={rowFigure(amount)}
      amountTone={amount.startsWith("+") ? "in" : "out"}
      icon={link ? "link" : undefined}
      tone={link ? "move" : "out"}
      leading={
        !link && tag ? (
          <GradientInitialAvatar
            name={counterparty.replace(/^@/, "")}
            colors={avatarColors(tag)}
            size={44}
          />
        ) : undefined
      }
      actions={trailing ? [] : actions}
      trailingActions={trailing ? actions : undefined}
      onClick={open}
      ariaLabel={rowCopy.aria.request}
    />
  )
}
