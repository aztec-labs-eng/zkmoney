import { useMemo } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  ActivityFeedRow,
  GradientInitialAvatar,
  avatarColors,
  type ActivityTileTone,
  type StatusLabel,
} from "@obsidion/web-ds"
import {
  SIPA_PROCESSING_COPY,
  WITHDRAWAL_FUNDS_UNSENT,
  bridgeInReturned,
  formatTimeLabel,
  upgradeRunValue,
  useEnsName,
  withdrawalGroupAmount,
  worstWithdrawalPhase,
  type FeedItem,
  type MoveItem,
} from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { upgradeRunTitle } from "../../../features/migration/upgradeCopy"
import { upgradeRunAccount } from "../../../features/migration/upgradeRunAccount"
import { bridgeInPaid } from "../../../features/deposit/bridgeInView"
import { withdrawalSent } from "../../../features/withdraw/oldVersionWithdrawals"
import {
  savingsMoveFigure,
  savingsMoveStatus,
  type SavingsAccount,
} from "../../../features/savings/savingsMove"
import { savingsEtaCopy } from "../../../features/savings/savingsMoveTiming"
import { selectHoldingRows } from "../../../features/savings/holdingRows"
import { holdingFace } from "../../../features/savings/HoldingLineRow/HoldingLineRow"
import { useSavings } from "../../../features/savings/useSavings"
import moveCopy from "../../../features/savings/savingsMove.copy"
import moveRowCopy from "../../../features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import { rowTimestamp, shortL1Addr, tokenFigure, usdAtomicFloor, usdFigure } from "../../format"
import {
  BRIDGE_IN_LABEL,
  phaseLabel,
  useRequestRow,
  useRowBehavior,
  type Of,
} from "../ActivityRow/ActivityRow"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import rowCopy from "../ActivityRow.copy"
import {
  depositRowAmount,
  depositRowStatusLabel,
  requestAmountText,
  rowView,
  upgradeRowStatusLabel,
} from "../../screens/activityView"
import { backupFeeStatus, backupFundingTitle, backupHoldLine } from "../../screens/backupFee"
import { withdrawalHeroAmount } from "../../screens/WithdrawalDetailModal"
import {
  activityStatus,
  activityType,
  type ActivityType,
} from "../../../features/activity/activityView"
import { CoinIcon } from "../../CoinIcon/CoinIcon"
import { ICONS } from "../../CoinIcon/coinIcons"
import copy from "./ActivityFeedEntry.copy"

/** A vault as the Activity page names and draws it: its name, and its coin when its symbol is known. */
export interface VaultFace {
  name: string
  coin?: string
}

/** Each vault's face, by holding id. */
export type VaultFaces = ReadonlyMap<string, VaultFace>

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

/** What an entry says: its title, its state's word, a line that replaces its time, its figure. */
interface EntryWords {
  title: string
  /** A coin that fills the tile in place of the glyph, such as a vault's. */
  coin?: string
  /** What kind of entry it is, where the title alone does not say, such as "Registration". */
  kind?: string
  label?: StatusLabel | string
  note?: string
  amount: string
}

function moveWords(
  item: MoveItem,
  perspective: SavingsAccount,
  vaults: VaultFaces,
  host: ReturnType<typeof useActivityHost>,
): EntryWords {
  const { move, state } = item
  const vault = vaults.get(move.holdingId)
  const into = move.direction === "in"
  const status = savingsMoveStatus(move, state)
  const figure = savingsMoveFigure(move, perspective, host.movePrice(move.holdingId))
  const eta = host.savingsEta(move, item.burn)
  return {
    coin: vault?.coin,
    title: vault
      ? fmt(into ? copy.title.toVault : copy.title.fromVault, { vault: vault.name })
      : into
      ? copy.title.toSavings
      : copy.title.fromSavings,
    label:
      status?.kind === "failed"
        ? moveCopy.failed
        : status?.kind === "recovered"
        ? moveCopy.recovered
        : status?.kind === "delayed"
        ? moveCopy.delayed
        : undefined,
    note: move.recoveredTo
      ? fmt(moveCopy.recoveredTo, { address: shortL1Addr(move.recoveredTo) })
      : eta && status?.kind === "moving"
      ? savingsEtaCopy(eta)
      : undefined,
    amount:
      figure === undefined
        ? rowCopy.amount.unknown
        : `${into === (perspective === "savings") ? "+" : "-"}${usdAtomicFloor(figure)}`,
  }
}

function useWords(item: FeedItem, vaults: VaultFaces): EntryWords {
  const host = useActivityHost()
  const { page } = useSession()
  const recipient = item.kind === "withdrawal" ? item.record.recipient : undefined
  const ensName = useEnsName(recipient, page.chain.ensName)
  const tag = (name: string) => fmt(rowCopy.counterparty.tag, { tag: name })
  switch (item.kind) {
    case "tx":
    case "link": {
      const row = rowView(item)
      const incoming = item.direction === "in"
      const viaLink = item.kind === "link" || !!item.link
      return {
        title: viaLink
          ? incoming
            ? copy.title.receivedViaPaylink
            : copy.title.sentViaPaylink
          : item.tx.action === "faucet"
          ? row.counterparty
          : fmt(incoming ? copy.title.receivedFrom : copy.title.sentTo, {
              name: row.counterparty,
            }),
        label: item.kind === "tx" && item.pending ? undefined : row.statusLabel,
        note:
          item.kind === "tx" && item.pending
            ? incoming
              ? copy.status.receiving
              : copy.status.sending
            : undefined,
        amount: row.amount,
      }
    }
    case "paidLink":
      return {
        title: copy.title.receivedViaPaylink,
        amount: requestAmountText(item.amount, "+", true),
      }
    case "withdrawal": {
      const { record, intent, registrationTag, delayed, fee } = item
      const backup = intent === "backup"
      const to = record.bridgeOut?.chainName ?? record.recipientAlias ?? ensName
      return {
        title:
          intent === "migration"
            ? rowCopy.counterparty.upgrade
            : backup
            ? backupFundingTitle(item, rowCopy.counterparty.backupPasskeyFee)
            : registrationTag
            ? tag(registrationTag)
            : fmt(copy.title.withdrawalTo, { name: to ?? shortL1Addr(record.recipient) }),
        kind:
          intent === "migration"
            ? record.phase === "done"
              ? rowCopy.badge.leftOldVersion
              : undefined
            : backup
            ? undefined
            : registrationTag
            ? rowCopy.badge.registration
            : record.source === "paylink"
            ? rowCopy.badge.paylinkToEthereum
            : undefined,
        label: backup ? backupFeeStatus(item) : phaseLabel(record.phase),
        note: delayed
          ? rowCopy.stuck
          : (fee && backupHoldLine(fee, record.tokenDecimals)) || undefined,
        amount: withdrawalHeroAmount(record, fee),
      }
    }
    case "withdrawalGroup":
      return {
        title: fmt(copy.title.withdrawalTo, {
          name: item.head.recipientAlias ?? shortL1Addr(item.head.recipient),
        }),
        label: item.unsent ? WITHDRAWAL_FUNDS_UNSENT : phaseLabel(worstWithdrawalPhase(item.group)),
        note: item.delayed ? rowCopy.stuck : undefined,
        amount: `-${usdFigure(withdrawalGroupAmount(item.group))}`,
      }
    case "oldVersionWithdrawal":
      return {
        title: fmt(copy.title.withdrawalTo, { name: shortL1Addr(item.record.to) }),
        kind: rowCopy.badge.oldVersion,
        label: item.record.phase === "done" ? undefined : rowCopy.status.releasing,
        amount: `-${usdFigure(formatUnits(withdrawalSent(item.record), DEFAULT_DECIMALS))}`,
      }
    case "upgrade": {
      const value = upgradeRunValue(item.run, host.upgradePricing)
      return {
        title: upgradeRunTitle[upgradeRunAccount(page.config, item.run.run)],
        label: upgradeRowStatusLabel(item.run),
        amount:
          value === undefined
            ? rowCopy.amount.unknown
            : `+${usdFigure(formatUnits(value, DEFAULT_DECIMALS))}`,
      }
    }
    case "deposit": {
      const { record, intent, subline, arriving, offer } = item
      const from = item.bridgeIn
        ? host.chainName(item.bridgeIn.originChainId)
        : record.walletName?.trim() || copy.ethereum
      return {
        title:
          intent === "registration"
            ? tag(item.tag ?? "")
            : intent === "migration"
            ? rowCopy.counterparty.upgrade
            : intent === "backup"
            ? backupFundingTitle(item)
            : fmt(copy.title.depositFrom, { name: from }),
        kind: intent === "registration" ? rowCopy.badge.registration : undefined,
        label: arriving ? rowCopy.status.pending : depositRowStatusLabel(record),
        note:
          subline === "stuck"
            ? rowCopy.stuck
            : subline
            ? SIPA_PROCESSING_COPY[subline.reason].short
            : undefined,
        amount: arriving
          ? arriving.net !== undefined
            ? `+${usdFigure(formatUnits(arriving.net, DEFAULT_DECIMALS))}`
            : ""
          : depositRowAmount(
              record,
              !!offer,
              host.depositDecimals(record.tokenAddress),
              item.tagPrice,
            ),
      }
    }
    case "bridgeIn": {
      const { record, pays } = item
      const back = record.status !== "pending" && record.status !== "filled"
      const returned = bridgeInReturned(record)
      return {
        title: pays
          ? fmt(copy.title.sentTo, { name: tag(pays.payee) })
          : fmt(copy.title.depositFrom, { name: host.chainName(record.originChainId) }),
        label: bridgeInPaid(record) ? rowCopy.status.paid : BRIDGE_IN_LABEL[record.status],
        amount: back
          ? tokenFigure(formatUnits(returned.amount, returned.decimals), returned.symbol)
          : `${pays ? "-" : "+"}${usdFigure(
              formatUnits(BigInt(record.outputAmount), record.outputDecimals),
            )}`,
      }
    }
    case "move":
      return moveWords(item, "main", vaults, host)
    case "tagPurchase":
      return {
        title: rowCopy.counterparty.tagPurchase,
        note: tag(item.tag),
        amount: `-${usdFigure(formatUnits(item.price, DEFAULT_DECIMALS))}`,
      }
    case "registration":
      return {
        title: host.registration ? tag(host.registration.tag) : rowCopy.counterparty.deposit,
        amount: host.registration?.amount ?? "",
      }
    case "request":
      return {
        title: rowCopy.counterparty.requestLink,
        amount: requestAmountText(item.amount, item.role === "incoming" ? "-" : "+", true),
      }
  }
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

/** The line under the title: what a running entry is doing, or its time after any state word. */
function subtitle(words: EntryWords, status: ReturnType<typeof activityStatus>, ts: number) {
  const line = statusLine(words, status, ts)
  return words.kind ? fmt(copy.withTime, { status: words.kind, time: line }) : line
}

function statusLine(words: EntryWords, status: ReturnType<typeof activityStatus>, ts: number) {
  const time = formatTimeLabel(ts)
  if (status === "failed")
    return fmt(copy.withTime, { status: words.label ?? copy.status.failed, time })
  if (words.note) return words.note
  if (status === "inProgress") return words.label ?? copy.status.inProgress
  return words.label && words.label !== rowCopy.status.paid
    ? fmt(copy.withTime, { status: words.label, time })
    : time
}

function Entry({ item, words, type }: { item: FeedItem; words: EntryWords; type: ActivityType }) {
  const { open, actions } = useRowBehavior(item)
  const status = activityStatus(item)
  const tile = TILE[type]
  return (
    <ActivityFeedRow
      title={words.title}
      subtitle={subtitle(words, status, item.ts)}
      amount={words.amount}
      amountTone={
        status === "failed"
          ? "failed"
          : status === "inProgress"
          ? "muted"
          : words.amount.startsWith("+")
          ? "in"
          : "out"
      }
      icon={tile.icon}
      tone={tile.tone}
      leading={words.coin ? <CoinIcon token={{ icon: words.coin }} size={44} /> : undefined}
      badge={status === "failed" ? "failed" : status === "inProgress" ? "progress" : undefined}
      badgeLabel={
        status === "failed"
          ? copy.status.failed
          : status === "inProgress"
          ? copy.status.inProgress
          : undefined
      }
      actions={actions}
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
  return <Entry item={item} words={moveWords(item, "savings", vaults, host)} type="moves" />
}

/** An unpaid request on the Requests page, with its actions under it. */
export function RequestFeedEntry({ item }: { item: Of<"request"> }) {
  const { open, actions, link, tag, counterparty, status, amount } = useRequestRow(item)
  return (
    <ActivityFeedRow
      title={counterparty}
      subtitle={fmt(copy.withTime, {
        status: link
          ? status
          : fmt(copy.withTime, { status: rowCopy.badge.requested, time: status }),
        time: rowTimestamp(item.ts),
      })}
      amount={amount}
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
      actions={actions}
      onClick={open}
      ariaLabel={rowCopy.aria.request}
    />
  )
}
