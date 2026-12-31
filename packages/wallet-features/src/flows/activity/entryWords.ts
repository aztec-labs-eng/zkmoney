import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  bridgeInReturned,
  savingsMoveFigure,
  savingsMoveStatus,
  upgradeRunValue,
  vaultSwapFigures,
  withdrawalGroupAmount,
  worstWithdrawalPhase,
  type ContactRow,
  type FeedItem,
  type HoldingPrice,
  type MoveItem,
  type MoveRecord,
  type PaymentRequest,
  type SavingsAccount,
  type SavingsMoveEta,
  type SipaDeposit,
  type UpgradePricing,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import copy from "../../activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import rowCopy from "../../activityRow.copy"
import { bridgeInCoinFigure, bridgeInLandingSymbol, bridgeInPaid } from "../../deposit/bridgeInView"
import processingReasonCopy from "../../deposit/processingReason.copy"
import { fmt } from "../../fmt"
import { assetFigure, tokenFigure, usdAtomicFloor, usdBalance, usdFigure } from "../../format"
import { upgradeRunTitle } from "../../migration/upgradeCopy"
import { savingsEtaCopy } from "../../savings/savingsEta"
import moveCopy from "../../savings/savingsMove.copy"
import moveRowCopy from "../../savings/SavingsMoveRow/SavingsMoveRow.copy"
import { requestAmountText } from "../../requestAmount"
import { shortAddr } from "../../shortenAddr"
import { taggedPayerName } from "../../splits/splitPayer"
import { WITHDRAWAL_PHASE_COPY } from "../../withdraw/withdrawalPhase"
import withdrawalPhaseCopy from "../../withdraw/withdrawalPhase.copy"
import { bridgeInNet, depositNet } from "../deposit/arrivingNet"
import { shortL1Addr } from "../l1Address"
import { backupFeeStatus, backupFundingTitle, backupHoldLine } from "../backupFee"
import type { VaultFaces } from "../savings/vaultFaces"
import { withdrawalSent } from "../withdraw/oldVersionWithdrawals"
import { withdrawalHeroAmount } from "../withdraw/withdrawalHeroAmount"
import {
  activityRow,
  arrivingRowLabel,
  depositRowAmount,
  depositRowStatusLabel,
  upgradeRowStatusLabel,
} from "./activityRows"
import type { ActivityStatus, ActivityType } from "../../activity/activityFilters"
import { activityStatus, activityType, isUnclaimedLink } from "./activityView"
import type { PaidLinkFace } from "./paidLinkFace"

/** The glyphs an entry's tile draws. */
export type EntryGlyph =
  | "arrow-up-right"
  | "arrow-down-left"
  | "arrow-down"
  | "arrow-line-right"
  | "link"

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
  label?: string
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
  glyph?: EntryGlyph
  /** The tile's badge where the state alone does not give it: a delayed move's clock. */
  badge?: { state: "waiting"; label: string }
}

/** What the front that lists the entries reads of the wallet for them. */
export interface EntryHost {
  /** A bridge chain's name from the profile; empty for a chain it does not list. */
  chainName(chainId: number): string
  /** The pending registration's tag and figure, while it has a row. */
  registration?: { tag: string; amount: string }
  /** The price of the holding a move is in, once read. */
  movePrice(holdingId: string | undefined): HoldingPrice | undefined
  /** What values an upgrade run in its credited asset. */
  upgradePricing: UpgradePricing
  /** The decimals of the row a deposit of `token` settles on. */
  depositDecimals(token: string | undefined): number | undefined
  /** The symbol `record` counts in, when it settles in an investing asset's token. */
  depositUnit(
    record: Pick<SipaDeposit, "rowToken" | "tokenAddress" | "tokenSymbol">,
  ): string | undefined
  /** The symbol `record` counts in, when it burned an investing asset's token. */
  withdrawalUnit(
    record: Pick<WithdrawalRecord, "deployment" | "executorUnwrap">,
  ): string | undefined
  /** How long a move still takes, once the rollup's timing is read. */
  savingsEta(move: MoveRecord, burn?: WithdrawalRecord): SavingsMoveEta | undefined
}

/** What the words read beyond the item. */
export interface WordsContext {
  host: EntryHost
  /** The account an upgrade run pays into. */
  upgradeAccount(run: string): SavingsAccount
  /** The withdrawal recipient's ENS name, once read. */
  ensName?: string
  vaults: VaultFaces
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
      const row = activityRow(item)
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
        label: backup ? backupFeeStatus(item) : WITHDRAWAL_PHASE_COPY[record.phase].pill,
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
          : WITHDRAWAL_PHASE_COPY[worstWithdrawalPhase(item.group)].pill,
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
    case "upgrade": {
      const value = upgradeRunValue(item.run, host.upgradePricing)
      return {
        title: upgradeRunTitle[ctx.upgradeAccount(item.run.run)],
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
          : rowCopy.bridgeIn[record.status],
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

/**
 * What the line under the title says before the time, after any kind word, and whether the time
 * follows it: an entry on its way says what it is doing instead.
 */
export function entryLead(
  words: EntryWords,
  status: ActivityStatus,
): { lead: string; timed: boolean } {
  const { kind, label, detail, note, sweep } = words
  if (sweep) return { lead: join(kind, copy.status.sweepNeeded, detail), timed: true }
  if (status === "failed") return { lead: join(kind, label ?? copy.status.failed), timed: true }
  if (note) return { lead: join(kind, note), timed: false }
  if (status === "inProgress")
    return { lead: join(kind, label ?? copy.status.inProgress), timed: false }
  const settled = label === rowCopy.status.paid ? undefined : label
  return { lead: join(kind, settled, detail), timed: true }
}

const GLYPH: Record<ActivityType, EntryGlyph> = {
  sent: "arrow-up-right",
  received: "arrow-down-left",
  deposits: "arrow-down",
  withdrawals: "arrow-line-right",
  moves: "arrow-up-right",
}

/** An entry's row as both fronts draw it, but for its line's time, which each front writes. */
export interface EntryRow {
  title: string
  /** What the line under the title says before the time; empty for one that is only its time. */
  lead: string
  /** Whether the time follows `lead`. */
  timed: boolean
  amount: string
  /** "in" a credit, "out" the primary color, "muted" while it runs, "failed" struck out. */
  tone: "in" | "out" | "muted" | "failed"
  /** The tile's glyph, which `coin` covers where the entry has one. */
  icon: EntryGlyph
  coin?: string
  /** The mark on the tile's corner, and what it says to a screen reader. */
  badge?: { state: "progress" | "failed" | "waiting" | "recovery"; label: string }
}

/** The row of an entry that says `words`. */
export function entryRow(item: FeedItem, words: EntryWords): EntryRow {
  const status = activityStatus(item)
  const badge = entryBadge(item, words, status)
  return {
    title: words.title,
    ...entryLead(words, status),
    amount: words.amount,
    tone:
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
        : "out",
    icon: words.glyph ?? GLYPH[activityType(item) ?? "received"],
    ...(words.coin && { coin: words.coin }),
    ...(badge && { badge }),
  }
}

/** The mark on an entry's tile: one that needs recovering warns, whatever else it says. */
function entryBadge(item: FeedItem, words: EntryWords, status: ActivityStatus): EntryRow["badge"] {
  if (words.label === moveRowCopy.stranded) return { state: "recovery", label: words.label }
  if (words.badge) return words.badge
  if (status === "failed") return { state: "failed", label: copy.status.failed }
  if (words.sweep) return { state: "waiting", label: copy.status.sweepNeeded }
  if (status === "inProgress" && !isUnclaimedLink(item))
    return { state: "progress", label: copy.status.inProgress }
  return undefined
}
