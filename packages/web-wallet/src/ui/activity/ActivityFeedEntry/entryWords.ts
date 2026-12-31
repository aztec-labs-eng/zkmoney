import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { StatusLabel } from "@obsidion/web-ds"
import {
  bridgeInReturned,
  savingsMoveFigure,
  savingsMoveStatus,
  upgradeRunValue,
  vaultSwapFigures,
  withdrawalGroupAmount,
  worstWithdrawalPhase,
  type FeedItem,
  type MoveItem,
  type SavingsAccount,
} from "@obsidion/front-core"
import { formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import processingReasonCopy from "@obsidion/wallet-features/deposit/processingReason.copy"
import withdrawalPhaseCopy from "@obsidion/wallet-features/withdraw/withdrawalPhase.copy"
import { fmt } from "../../../lib/fmt"
import dappCopy from "@obsidion/wallet-features/activity/dappCall.copy"
import { dappCallNames, dappSite } from "@obsidion/wallet-features/activity/dappCallView"
import { upgradeRunTitle } from "@obsidion/wallet-features/migration/upgradeCopy"
import { upgradeRunAccount } from "@obsidion/wallet-features/flows/migration/upgradeRunAccount"
import {
  bridgeInCoinFigure,
  bridgeInLandingSymbol,
  bridgeInPaid,
} from "@obsidion/wallet-features/deposit/bridgeInView"
import { bridgeInNet, depositNet } from "@obsidion/wallet-features/flows/deposit/arrivingNet"
import { assetFigure } from "@obsidion/wallet-features/format"
import { withdrawalSent } from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
import moveCopy from "@obsidion/wallet-features/savings/savingsMove.copy"
import moveRowCopy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import {
  shortAddr,
  shortL1Addr,
  tokenFigure,
  usdAtomicFloor,
  usdBalance,
  usdFigure,
} from "../../parts/format"
import { BRIDGE_IN_LABEL, phaseLabel } from "../ActivityRow/ActivityRow"
import type { ActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import rowCopy from "../../parts/ActivityRow.copy"
import {
  arrivingRowLabel,
  depositRowAmount,
  depositRowStatusLabel,
  requestAmountText,
  rowView,
  upgradeRowStatusLabel,
} from "../../parts/activityView"
import { backupFeeStatus, backupFundingTitle, backupHoldLine } from "../../parts/backupFee"
import { withdrawalHeroAmount } from "../../withdraw/WithdrawalDetailModal"
import type { ActivityStatus } from "@obsidion/wallet-features/flows/activity/activityView"
import type { VaultFaces } from "../../savings/vaultFaces"
import copy from "./ActivityFeedEntry.copy"
import type { ContactRow, PaymentRequest } from "@obsidion/front-core"
import type { PaidLinkFace } from "@obsidion/wallet-features/flows/activity/paidLinkFace"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"

/**
 * What an entry says. The title names the other side; the line under it is the state or the
 * address, then the time.
 */
export interface EntryWords {
  title: string
  /** A coin that fills the tile in place of the glyph, such as a vault's. */
  coin?: string
  /** What kind of entry it is, where the title alone does not say, such as "Registration". */
  kind?: string
  label?: StatusLabel | string
  /** Before the time once the entry settles: an address, or which way a move went. */
  detail?: string
  /** In place of the line while the entry runs. */
  note?: string
  amount: string
  /** An unsigned figure, in the primary color even while it runs: a move between own accounts. */
  neutral?: true
  /** A deposit that waits on a manual sweep. */
  sweep?: true
  /** The tile's glyph where the kind of activity does not give it: a paylink's link. */
  glyph?: string
  /** The tile's badge where the state alone does not give it: a delayed move's clock. */
  badge?: { state: "waiting"; label: string }
}

/** What the words read beyond the item. */
export interface WordsContext {
  host: Pick<
    ActivityHost,
    | "chainName"
    | "registration"
    | "movePrice"
    | "upgradePricing"
    | "depositDecimals"
    | "depositUnit"
    | "withdrawalUnit"
    | "savingsEta"
  >
  config: Parameters<typeof upgradeRunAccount>[0]
  /** The withdrawal recipient's ENS name, once read. */
  ensName?: string
  vaults: VaultFaces
  /** Today, as `localDay` of the Page's clock. */
  today: number
  /** The account's contacts, which name a payee's tag by its saved name. */
  contacts?: readonly ContactRow[]
  /** Who paid a paid request link, and how, where it was paid another way. */
  paidLink?: (request: PaymentRequest) => PaidLinkFace
}

const tag = (name: string) => fmt(rowCopy.counterparty.tag, { tag: name })
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ")

/** One Savings move, as `perspective` sees it. Signed under Savings, unsigned under the Wallet. */
export function moveWords(
  item: MoveItem,
  perspective: SavingsAccount,
  { host, vaults }: Pick<WordsContext, "host" | "vaults">,
): EntryWords {
  const { move, state } = item
  const vaultTitle = (holdingId: string) => {
    const vault = vaults.get(holdingId)
    return vault ? fmt(copy.title.vault, { vault: vault.name }) : copy.title.savings
  }
  const into = move.direction === "in"
  const switched = move.intoHoldingId
  const lands = switched ?? move.holdingId
  const status = savingsMoveStatus(move, state)
  const price = host.movePrice(move.holdingId)
  const figure = switched
    ? vaultSwapFigures(move, price, host.movePrice(switched)).left
    : savingsMoveFigure(move, perspective, price)
  const eta = host.savingsEta(move, item.burn)
  const value = figure === undefined ? undefined : usdAtomicFloor(figure)
  const route =
    switched &&
    fmt(moveRowCopy.switchRoute, {
      from: price?.assetSymbol ?? moveRowCopy.noFigure,
      to: host.movePrice(switched)?.assetSymbol ?? moveRowCopy.noFigure,
    })
  return {
    coin: vaults.get(lands)?.coin,
    glyph: into ? "arrow-down-left" : "arrow-up-right",
    title: route ? moveRowCopy.switched : vaultTitle(lands),
    label:
      status?.kind === "failed"
        ? moveCopy.failed
        : status?.kind === "recovered"
        ? moveCopy.recovered
        : status?.kind === "stranded"
        ? moveRowCopy.stranded
        : undefined,
    badge: status?.kind === "delayed" ? { state: "waiting", label: moveCopy.delayed } : undefined,
    detail: route || (into ? copy.move.movedFromWallet : copy.move.movedToWallet),
    note: move.recoveredTo
      ? fmt(moveCopy.recoveredTo, { address: shortL1Addr(move.recoveredTo) })
      : status?.kind === "moving" || status?.kind === "delayed"
      ? join(
          route ? moveCopy.switching : into ? copy.move.movingFromWallet : copy.move.movingToWallet,
          status.kind === "delayed" ? moveCopy.delayed : eta && savingsEtaCopy(eta),
        )
      : undefined,
    amount:
      value === undefined
        ? rowCopy.amount.unknown
        : perspective === "main" || switched
        ? value
        : `${into ? "+" : "-"}${value}`,
    ...(perspective === "main" || switched ? { neutral: true as const } : {}),
  }
}

const DOLLARS = /^([+-]?)\$([\d,]+(?:\.\d+)?)$/

/** A row's dollar figure in the one form every row shows: `-$1,000.02`. Other figures pass as they are. */
export function rowFigure(amount: string): string {
  const parts = DOLLARS.exec(amount)
  return parts ? `${parts[1]}${usdBalance(parts[2].replaceAll(",", ""))}` : amount
}

/** A title that is an address, in the short form: `0x8d2F…41c9`. */
export function rowTitle(title: string): string {
  return /^0x[0-9a-fA-F]+(?:\.{3}[0-9a-fA-F]+)?$/.test(title) ? shortAddr(title) : title
}

/** What a feed entry says, by the one rule: the other side, then its state or address and time. */
export function entryWords(item: FeedItem, ctx: WordsContext): EntryWords {
  const words = kindWords(item, ctx)
  return { ...words, title: rowTitle(words.title), amount: rowFigure(words.amount) }
}

function kindWords(item: FeedItem, ctx: WordsContext): EntryWords {
  const { host } = ctx
  switch (item.kind) {
    case "tx":
    case "link": {
      const row = rowView(item, ctx.today)
      const viaLink = item.kind === "link" || !!item.link
      const sending = item.kind === "tx" && item.pending
      return {
        title: viaLink ? copy.title.paylink : row.counterparty,
        ...(viaLink && { glyph: "link" }),
        label: sending ? undefined : row.statusLabel,
        note: sending
          ? item.direction === "in"
            ? copy.status.receiving
            : copy.status.sending
          : undefined,
        amount: row.amount,
      }
    }
    case "paidLink": {
      const face = ctx.paidLink?.(item.request) ?? { outside: false }
      return {
        title: face.payer ?? copy.title.someoneViaLink,
        detail: face.method,
        amount: requestAmountText(item.amount, face.outside ? "" : "+", true),
        ...(face.outside && { neutral: true as const }),
      }
    }
    case "withdrawal": {
      const { record, intent, registrationTag, delayed, fee, cost } = item
      const backup = intent === "backup"
      const plain = intent !== "migration" && !backup && !registrationTag
      return {
        title:
          intent === "migration"
            ? rowCopy.counterparty.upgrade
            : backup
            ? backupFundingTitle(item, rowCopy.counterparty.backupPasskeyFee)
            : registrationTag
            ? tag(registrationTag)
            : record.bridgeOut?.chainName ?? record.recipientAlias ?? ctx.ensName ?? copy.ethereum,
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
        detail: plain ? shortL1Addr(record.recipient) : undefined,
        note: delayed
          ? rowCopy.stuck
          : (fee && backupHoldLine(fee, record.tokenDecimals)) || undefined,
        amount: withdrawalHeroAmount(record, fee?.amount ?? cost, host.withdrawalUnit(record)),
      }
    }
    case "withdrawalGroup":
      return {
        title: item.head.recipientAlias ?? copy.ethereum,
        label: item.unsent
          ? withdrawalPhaseCopy.fundsUnsent
          : phaseLabel(worstWithdrawalPhase(item.group)),
        detail: shortL1Addr(item.head.recipient),
        note: item.delayed ? rowCopy.stuck : undefined,
        amount: `-${usdFigure(withdrawalGroupAmount(item.group))}`,
      }
    case "oldVersionWithdrawal":
      return {
        title: copy.ethereum,
        kind: rowCopy.badge.oldVersion,
        label: item.record.phase === "done" ? undefined : rowCopy.status.releasing,
        detail: shortL1Addr(item.record.to),
        amount: `-${usdFigure(formatUnits(withdrawalSent(item.record), DEFAULT_DECIMALS))}`,
      }
    case "dappCall": {
      const { origin, calls } = item.op.payload
      return {
        title: dappSite(origin),
        kind: dappCopy.app,
        detail: dappCallNames(calls),
        amount: "",
        glyph: "plugs-connected",
      }
    }
    case "upgrade": {
      const value = upgradeRunValue(item.run, host.upgradePricing)
      return {
        title: upgradeRunTitle[upgradeRunAccount(ctx.config, item.run.run)],
        label: upgradeRowStatusLabel(item.run),
        amount:
          value === undefined
            ? rowCopy.amount.unknown
            : `+${usdFigure(formatUnits(value, DEFAULT_DECIMALS))}`,
      }
    }
    case "deposit": {
      const { record, intent, subline, arriving, offer } = item
      // On its way, it credits its net: off its stored fee, else off the fee its bridge-in quoted.
      const net =
        item.pending && !arriving
          ? item.bridgeIn
            ? bridgeInNet(item.bridgeIn, record)
            : depositNet(record)
          : undefined
      const from = record.walletAddress ?? record.fundingFromAddress
      return {
        title:
          intent === "registration"
            ? tag(item.tag ?? "")
            : intent === "migration"
            ? rowCopy.counterparty.upgrade
            : intent === "backup"
            ? backupFundingTitle(item)
            : item.bridgeIn
            ? host.chainName(item.bridgeIn.originChainId)
            : record.walletName?.trim() || copy.ethereum,
        kind: intent === "registration" ? rowCopy.badge.registration : undefined,
        label: arriving ? rowCopy.status.pending : depositRowStatusLabel(record, net),
        detail: intent === "deposit" && from ? shortL1Addr(from) : undefined,
        note:
          subline === "stuck"
            ? rowCopy.stuck
            : subline
            ? processingReasonCopy[subline.reason].short
            : undefined,
        amount: arriving
          ? arriving.net !== undefined
            ? `+${usdFigure(formatUnits(arriving.net, DEFAULT_DECIMALS))}`
            : ""
          : depositRowAmount(
              record,
              !!offer,
              host.depositDecimals(record.tokenAddress),
              host.depositUnit(record),
              net,
            ),
        ...(offer?.action === "sweep" ? { sweep: true as const } : {}),
      }
    }
    case "bridgeIn": {
      const { record, pays } = item
      const net = bridgeInNet(record, undefined)
      const back = record.status !== "pending" && record.status !== "filled"
      const returned = bridgeInReturned(record)
      return {
        title: pays
          ? taggedPayerName(pays.payee, ctx.contacts ?? [])
          : host.chainName(record.originChainId),
        label: bridgeInPaid(record)
          ? rowCopy.status.paid
          : record.status === "filled" && !pays
          ? arrivingRowLabel(net)
          : BRIDGE_IN_LABEL[record.status],
        amount: back
          ? tokenFigure(formatUnits(returned.amount, returned.decimals), returned.symbol)
          : `${pays ? "-" : net === "unknown" ? "" : "+"}${
              typeof net === "bigint"
                ? assetFigure(net, record.outputDecimals, bridgeInLandingSymbol(record))
                : bridgeInCoinFigure(record) ??
                  usdFigure(formatUnits(BigInt(record.outputAmount), record.outputDecimals))
            }`,
      }
    }
    case "move":
      return moveWords(item, "main", ctx)
    case "registration":
      return {
        title: host.registration ? tag(host.registration.tag) : rowCopy.counterparty.deposit,
        kind: host.registration ? rowCopy.badge.registration : undefined,
        amount: host.registration?.amount ?? "",
      }
    case "request":
      return {
        title: rowCopy.counterparty.requestLink,
        amount: requestAmountText(item.amount, item.role === "incoming" ? "-" : "+", true),
      }
  }
}

/** The line under the title: the state or address, then the time, after any kind word. */
export function entryLine(words: EntryWords, status: ActivityStatus, ts: number): string {
  const time = formatTimeLabel(ts)
  const line = words.sweep
    ? join(copy.status.sweepNeeded, words.detail, time)
    : status === "failed"
    ? join(words.label ?? copy.status.failed, time)
    : words.note
    ? words.note
    : status === "inProgress"
    ? words.label ?? copy.status.inProgress
    : join(words.label === rowCopy.status.paid ? undefined : words.label, words.detail, time)
  return join(words.kind, line)
}
