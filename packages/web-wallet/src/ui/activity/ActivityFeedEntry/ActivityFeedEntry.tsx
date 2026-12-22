import { ActivityFeedRow, GradientInitialAvatar, type StatusLabel } from "@obsidion/web-ds"
import type { FeedItem, MoveItem } from "@obsidion/front-core"
import { useEnsName, useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import moveRowCopy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import { rowTimestamp } from "../../parts/format"
import { useRequestRow, useRowBehavior, type Of } from "../ActivityRow/ActivityRow"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import rowCopy from "../../parts/ActivityRow.copy"
import {
  activityStatus,
  activityType,
  type ActivityType,
} from "@obsidion/wallet-features/flows/activity/activityView"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { useCompactLayout } from "../../parts/usePhoneLayout"
import {
  entryLine,
  entryWords,
  moveWords,
  rowFigure,
  rowTitle,
  type EntryWords,
  type WordsContext,
} from "./entryWords"
import copy from "./ActivityFeedEntry.copy"

import type { VaultFaces } from "../../savings/vaultFaces"
import { useContactDirectory } from "../../../session/contacts"
import { isUnclaimedLink } from "@obsidion/wallet-features/flows/paylink/unclaimedLink"
import { useClaimSources } from "@obsidion/wallet-features/flows/notifications/useClaimSources"
import { paidLinkFace } from "@obsidion/wallet-features/flows/activity/paidLinkFace"

export type { VaultFace, VaultFaces } from "../../savings/vaultFaces"

const GLYPH: Record<ActivityType, string> = {
  sent: "arrow-up-right",
  received: "arrow-down-left",
  deposits: "arrow-down",
  withdrawals: "arrow-line-right",
  moves: "arrow-up-right",
}

export interface EntrySource {
  vaults: VaultFaces
  config: WordsContext["config"]
  ensNames: Parameters<typeof useEnsName>[1]
}

function useWords(item: FeedItem, { vaults, config, ensNames }: EntrySource): EntryWords {
  const host = useActivityHost()
  const recipient = item.kind === "withdrawal" ? item.record.recipient : undefined
  const ensName = useEnsName(recipient, ensNames)
  const { page } = useSession()
  const today = localDay(useStore(page.wallClock))
  const { contacts } = useContactDirectory()
  const claims = useClaimSources(useSession(), contacts)
  const rows = host.feed.csv.transactions
  return entryWords(item, {
    host,
    config,
    ensName: ensName ?? undefined,
    vaults,
    today,
    contacts,
    paidLink: (request) => paidLinkFace(request, rows, claims),
  })
}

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
  registration: rowCopy.aria.registration,
}

const NEEDS_RECOVERY = "Needs recovery" satisfies StatusLabel

function Entry({ item, words, type }: { item: FeedItem; words: EntryWords; type: ActivityType }) {
  const { open, actions } = useRowBehavior(item)
  const compact = useCompactLayout()
  const status = activityStatus(item)
  const inline = !compact && actions.length > 0 ? actions : undefined
  const recovery = words.label === NEEDS_RECOVERY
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
      icon={words.glyph ?? GLYPH[type]}
      leading={words.coin ? <CoinIcon token={{ icon: words.coin }} size={40} /> : undefined}
      badge={
        (recovery ? "recovery" : words.badge?.state) ??
        (status === "failed"
          ? "failed"
          : words.sweep
          ? "waiting"
          : status === "inProgress" && !isUnclaimedLink(item)
          ? "progress"
          : undefined)
      }
      badgeLabel={
        (recovery ? NEEDS_RECOVERY : words.badge?.label) ??
        (status === "failed"
          ? copy.status.failed
          : words.sweep
          ? copy.status.sweepNeeded
          : status === "inProgress" && !isUnclaimedLink(item)
          ? copy.status.inProgress
          : undefined)
      }
      actions={inline ? [] : actions}
      trailingActions={inline}
      onClick={open}
      ariaLabel={ARIA[item.kind]}
    />
  )
}

export function ActivityFeedEntry({ item, source }: { item: FeedItem; source: EntrySource }) {
  const words = useWords(item, source)
  return <Entry item={item} words={words} type={activityType(item) ?? "received"} />
}

export function SavingsFeedEntry({
  item,
  vaults,
  unsigned = false,
}: {
  item: MoveItem
  vaults: VaultFaces
  unsigned?: boolean
}) {
  const host = useActivityHost()
  const words = moveWords(item, "savings", { host, vaults })
  const amount = rowFigure(words.amount)
  return (
    <Entry
      item={item}
      words={{ ...words, amount: unsigned ? amount.replace(/^[+-]/, "") : amount }}
      type="moves"
    />
  )
}

export function RequestFeedEntry({
  item,
  leaving = false,
}: {
  item: Of<"request">
  leaving?: boolean
}) {
  const row = useRequestRow(item)
  const today = useStore(useSession().page.wallClock, localDay)
  const { open, link, tag, counterparty, status, amount, anyAmount } = row
  const compact = useCompactLayout()
  const { actions } = row
  const note = item.role === "incoming" ? undefined : item.request.note?.trim()
  return (
    <ActivityFeedRow
      title={(link && note) || rowTitle(counterparty)}
      subtitle={fmt(copy.withTime, {
        status: link ? status : item.role === "incoming" ? copy.askedYou : note || copy.youAsked,
        time: rowTimestamp(item.ts, today),
      })}
      amount={rowFigure(amount).replace(/^[+-]/, "")}
      amountTone={anyAmount ? "words" : undefined}
      icon={link ? "link" : undefined}
      badge={item.role === "incoming" ? "waiting" : undefined}
      badgeLabel={item.role === "incoming" ? status : undefined}
      leading={
        !link && tag ? (
          <GradientInitialAvatar
            name={counterparty.replace(/^@/, "")}
            size={40}
            tone={item.contact ? "friend" : "other"}
          />
        ) : undefined
      }
      actions={compact ? actions : []}
      trailingActions={compact ? undefined : actions}
      onClick={open}
      ariaLabel={rowCopy.aria.request}
      leaving={leaving ? "later" : undefined}
    />
  )
}
