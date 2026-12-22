import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  depositAmounts,
  depositSettlesIn,
  isNativeEth,
  isZeroAddress,
  normalizeTag,
  tokenAmount,
  withdrawalAmounts,
  type ArrivalGrid,
  type BridgeActivityItem,
  type BurnMove,
  type ContactRow,
  type BridgeInRecord,
  type MoveDirection,
  type NotificationAbout,
  type NotificationEntry,
  type PaylinkRecord,
  type PaymentRequest,
  type PayMethod,
  type SplitRecord,
  type TokenTransaction,
  type WithdrawalPhase,
  bridgeInReturned,
  INTERRUPTED_ERRORS,
  shownSipaPhase,
} from "@obsidion/front-core/headless"
import { savingsMoveLabel } from "../../savings/savingsMoveLabel"
import { bridgeInCoinFigure, bridgeInInvested } from "../../deposit/bridgeInView"
import processingReasonCopy from "../../deposit/processingReason.copy"
import { WITHDRAWAL_PHASE_COPY } from "../../withdraw/withdrawalPhase"
import { DEPOSIT_PHASE_COPY } from "../../depositPhase"
import { truncateMiddle } from "../../truncateMiddle"
import { shortenAddressSm } from "../../shortenAddr"
import { itemNote } from "../migration/residualNotes"
import { rowLabels, stepCounter } from "../../backupPasskey/screens/AddTracker/trackerSteps"
import { operationText, type FailureWords } from "../../operations/operationEntries"
import { withdrawalSent } from "../withdraw/oldVersionWithdrawals"
import { fmt } from "../../fmt"
import { assetFigure, tokenFigure, usdAtomicFloor } from "../../format"
import { shortL1Addr } from "../l1Address"
import copy from "../../notifications/notifications.copy"
import { depositUnit, withdrawalUnit, type AssetUnits } from "../token/assetUnits"
import { withdrawalFailureText } from "../../withdraw/withdrawalFailure"
import { shareRequestAmount } from "../../splits/sharePay"
import shareCopy from "../../splits/SharePaySheet/SharePaySheet.copy"
import { taggedPayerName } from "../../splits/splitPayer"
import { payWayInline } from "../payDetails/payWays"
import { arrivalAhead } from "../invest/investAsset"
import { depositNet } from "../deposit/arrivingNet"
import { formatTimeLabel } from "../../dateLabels"

export interface BridgeChains {
  chains: readonly { chainId: number; name: string }[]
}

const QUOTE_CHARS = 90

export interface NotificationText {
  title: string
  description: string
  toast?: string
}

const dollars = (atomic: bigint, decimals: number = DEFAULT_DECIMALS): string =>
  usdAtomicFloor(atomic, decimals)

function dollarsOf(display: string): string {
  try {
    return dollars(parseUnits(display, DEFAULT_DECIMALS))
  } catch {
    return dollars(0n)
  }
}

const ROW_INTERRUPTED: Partial<Record<string, string>> = {
  "send": INTERRUPTED_ERRORS.send,
  "paylink-create": INTERRUPTED_ERRORS.paylinkCreate,
  "paylink-claim": INTERRUPTED_ERRORS.paylinkClaim,
}

const FAILURE_WORDS: FailureWords = {
  interrupted: (flow) => ROW_INTERRUPTED[flow],
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const HEX = /^0x[0-9a-fA-F]+$/

function receiveFrom(tx: TokenTransaction, contacts: readonly ContactRow[]): string {
  if (isZeroAddress(tx.from) || isZeroAddress(tx.senderL2Address)) return copy.receive.faucet
  const from = tx.from
  if (from && !ADDRESS.test(from) && !HEX.test(from)) {
    const tag = normalizeTag(from)
    return tag ? taggedPayerName(tag, contacts) : from
  }
  const addr = tx.senderL2Address ?? from
  return addr ? truncateMiddle(addr, 15) : copy.receive.unknown
}

const paylinkAmount = (tx: PaylinkRecord | undefined) =>
  tx?.token ? fmt(copy.paylink.amount, { amount: dollars(tx.amountAtomic, tx.token.decimals) }) : ""

const savingsOf = ({
  item,
  move,
}: {
  item: BridgeActivityItem
  move?: BurnMove
}): { direction: MoveDirection; value?: string; intoHoldingId?: string } | undefined =>
  item.kind === "bridge.withdrawal" ? item.record.skyMove ?? move : undefined

const savingsLabel = (savings: { direction: MoveDirection; intoHoldingId?: string }) =>
  savings.intoHoldingId === undefined ? savingsMoveLabel(savings.direction) : copy.bridge.switching

const bridgeOutOf = (item: BridgeActivityItem) =>
  item.kind === "bridge.withdrawal" ? item.record.bridgeOut : undefined

function bridgeAmount(
  about: { item: BridgeActivityItem; move?: BurnMove },
  units?: AssetUnits,
): string {
  const { item } = about
  const savings = savingsOf(about)
  if (savings?.direction === "out")
    return savings.value === undefined ? copy.bridge.fromSavings : dollars(BigInt(savings.value))
  if (item.kind === "bridge.withdrawal") {
    const { amount, tokenDecimals } = item.record
    const unit = withdrawalUnit(units, item.record)
    return unit
      ? assetFigure(withdrawalAmounts(item.record).grossAtomic, tokenDecimals, unit)
      : dollarsOf(amount)
  }
  const { record } = item
  const decimals = record.rowToken ? undefined : record.tokenDecimals
  const amounts = depositAmounts(record, decimals)
  const recovered = record.phase === "recovered"
  const unit = depositUnit(units, record)
  if (unit)
    return assetFigure(
      recovered ? amounts.grossAtomic : amounts.netAtomic,
      decimals ?? DEFAULT_DECIMALS,
      unit,
    )
  const figure = recovered ? amounts.grossDisplay : amounts.netDisplay
  return isNativeEth(item.record.tokenAddress)
    ? fmt(copy.bridge.eth, { amount: tokenAmount(figure) })
    : dollarsOf(figure)
}

function bridgeOutArrived(item: BridgeActivityItem): string | undefined {
  if (item.kind !== "bridge.withdrawal") return undefined
  const { bridgeOut, swapOutput, swapOutputDecimals } = item.record
  if (!bridgeOut || swapOutput === undefined || swapOutputDecimals === undefined) return undefined
  const atomic = BigInt(bridgeOut.filledAmount ?? bridgeOut.minReceived)
  return `${tokenAmount(formatUnits(atomic, swapOutputDecimals))} ${swapOutput}`
}

const RELEASING_PHASES: ReadonlySet<WithdrawalPhase> = new Set([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

function withdrawalLive(phase: WithdrawalPhase, destination: string | undefined): string {
  return destination !== undefined && RELEASING_PHASES.has(phase)
    ? fmt(copy.bridge.releasingTo, { chain: destination })
    : WITHDRAWAL_PHASE_COPY[phase].live ?? ""
}

export interface ArrivalClock {
  grid: ArrivalGrid
  now: number
}

function investArrival(
  item: BridgeActivityItem,
  units?: AssetUnits,
  clock?: ArrivalClock,
): string | undefined {
  const arrival = investArrivalAt(item, units, clock)
  if (!arrival) return undefined
  return arrival.at === undefined
    ? copy.bridge.arrivesInvestmentsSoon
    : fmt(copy.bridge.arrivesInvestments, { time: formatTimeLabel(arrival.at) })
}

function investArrivalAt(
  item: BridgeActivityItem,
  units?: AssetUnits,
  clock?: ArrivalClock,
): { at: number | undefined } | undefined {
  if (item.kind !== "bridge.sipaDeposit") return undefined
  const token = depositSettlesIn(item.record)
  if (!token || !units?.has(token)) return undefined
  return { at: clock && arrivalAhead(clock.grid, item.record.startTime, clock.now) }
}

function bridgeLive(
  about: Extract<NotificationAbout, { kind: "bridgeLive" }>,
  units?: AssetUnits,
  clock?: ArrivalClock,
): NotificationText {
  const { item, migration, reason } = about
  const savings = savingsOf(about)
  const withdrawal = item.kind === "bridge.withdrawal"
  const bridgeOut = bridgeOutOf(item)
  const title = migration
    ? copy.bridge.upgrading
    : savings
    ? savingsLabel(savings)
    : bridgeOut
    ? fmt(copy.bridge.bridgeOutLive, { chain: bridgeOut.chainName })
    : withdrawal
    ? item.record.source === "paylink"
      ? copy.bridge.paylinkWithdrawalLive
      : copy.bridge.withdrawalLive
    : copy.bridge.depositLive
  if (savings) return { title, description: bridgeAmount(about, units) }
  if (!reason && item.kind === "bridge.sipaDeposit" && depositNet(item.record) === "unknown") {
    const receiving = fmt(copy.bridge.receiving, { token: item.record.tokenSymbol })
    const at = investArrivalAt(item, units, clock)?.at
    return {
      title,
      description:
        at === undefined
          ? receiving
          : fmt(copy.bridge.live, {
              amount: receiving,
              label: fmt(copy.bridge.arrivesInvestments, { time: formatTimeLabel(at) }),
            }),
    }
  }
  const amount = bridgeAmount(about, units)
  const label = reason
    ? processingReasonCopy[reason].short
    : item.kind === "bridge.withdrawal"
    ? withdrawalLive(item.record.phase, bridgeOut?.chainName)
    : investArrival(item, units, clock) ??
      DEPOSIT_PHASE_COPY[shownSipaPhase(item.record)].live ??
      ""
  return { title, description: fmt(copy.bridge.live, { amount, label }) }
}

function bridgeEnded(
  about: Extract<NotificationAbout, { kind: "bridgeEnded" }>,
  units?: AssetUnits,
): NotificationText {
  const { item, outcome, migration } = about
  const done = outcome === "done"
  const recovered = item.record.phase === "recovered"
  const savings = savingsOf(about)
  const bridgeOut = bridgeOutOf(item)
  const what = bridgeOut
    ? copy.bridge.bridgeOut
    : item.kind === "bridge.withdrawal" && item.record.source === "paylink"
    ? copy.bridge.paylinkWithdrawal
    : copy.bridge.withdrawal
  const title =
    migration && !recovered
      ? done
        ? copy.bridge.upgradeComplete
        : copy.bridge.upgradeFailed
      : savings
      ? done
        ? savingsLabel(savings)
        : copy.bridge.moveFailed
      : item.kind === "bridge.withdrawal"
      ? fmt(recovered ? copy.bridge.recovered : done ? copy.bridge.complete : copy.bridge.failed, {
          what,
        })
      : recovered
      ? copy.bridge.depositRecovered
      : done
      ? copy.bridge.depositComplete
      : copy.bridge.depositFailed
  const failure = item.kind === "bridge.withdrawal" ? withdrawalFailureText(item.record) : undefined
  if (!done) return { title, description: failure ?? copy.bridge.tapForDetails }
  const amount = bridgeAmount(about, units)
  const description = recovered
    ? fmt(copy.bridge.returned, { amount })
    : savings
    ? amount
    : bridgeOut
    ? fmt(copy.bridge.arrivedOn, {
        amount: bridgeOutArrived(item) ?? amount,
        chain: bridgeOut.chainName,
      })
    : item.kind === "bridge.withdrawal"
    ? fmt(copy.bridge.sentToEthereum, { amount })
    : fmt(copy.bridge.arrived, { amount })
  return { title, description }
}

export function bridgeInFilledWords(
  record: Pick<BridgeInRecord, "outputToken" | "pays">,
  units?: AssetUnits,
): "filledInvestmentsDescription" | "filledDescription" | undefined {
  const invested = bridgeInInvested(record, units?.keys())
  if (invested === undefined) return undefined
  return invested ? "filledInvestmentsDescription" : "filledDescription"
}

function bridgeInEnded(
  about: Extract<NotificationAbout, { kind: "bridgeInEnded" | "paymentBridgeEnded" }>,
  contacts: readonly ContactRow[],
  bridge?: BridgeChains,
  units?: AssetUnits,
): NotificationText {
  const { record } = about
  const words = copy.bridgeIn
  if (record.status === "filled") {
    const amount =
      bridgeInCoinFigure(record) ??
      tokenFigure(
        formatUnits(BigInt(record.outputAmount), record.outputDecimals),
        record.outputSymbol,
      )
    return record.pays
      ? {
          title: copy.paymentBridge.filled,
          description: fmt(copy.paymentBridge.filledDescription, {
            amount,
            name: taggedPayerName(record.pays.payee, contacts),
          }),
        }
      : {
          title: words.filled,
          description: fmt(
            words[bridgeInFilledWords(record, units) ?? "filledUnplacedDescription"],
            {
              amount,
            },
          ),
        }
  }
  const sent = tokenFigure(
    formatUnits(BigInt(record.inputAmount), record.inputDecimals),
    record.symbol,
  )
  const back = bridgeInReturned(record)
  const returned = tokenFigure(formatUnits(back.amount, back.decimals), back.symbol)
  const network =
    bridge?.chains.find((c) => c.chainId === record.originChainId)?.name ?? words.otherChain
  const figures = { amount: sent, returned, network }
  switch (record.status) {
    case "refunded":
      return {
        title: words.refunded,
        description: fmt(
          back.other ? words.refundedAsDescription : words.refundedDescription,
          figures,
        ),
      }
    case "failed":
      return { title: words.failed, description: fmt(words.failedDescription, figures) }
    default:
      return {
        title: words.expired,
        description: fmt(
          back.other ? words.expiredAsDescription : words.expiredDescription,
          figures,
        ),
      }
  }
}

function registrationLive(
  about: Extract<NotificationAbout, { kind: "registrationLive" }>,
): NotificationText {
  const r = copy.registration
  const securing = fmt(r.securing, { tag: about.tag })
  if (about.reason)
    return { title: r.received, description: processingReasonCopy[about.reason].short }
  switch (about.stage) {
    case "funding":
      return { title: r.claimingTag, description: securing }
    case "received":
      return { title: r.received, description: securing }
    case "sweeping":
      return { title: r.sweeping, description: r.sweepingDescription }
    case "claiming":
      return { title: fmt(r.claiming, { tag: about.tag }), description: r.claimingDescription }
    case "crediting":
      return { title: r.crediting, description: r.creditingDescription }
  }
}

function eventText(
  about: Extract<NotificationAbout, { kind: "event" }>,
  contacts: readonly ContactRow[],
): NotificationText {
  const { event } = about
  switch (event.kind) {
    case "reorg": {
      const { outcome, incoming, withdrawal } = event.data
      const r = copy.reorg
      if (outcome === "failed")
        return { title: r.failed, description: incoming ? r.failedIncoming : r.failedOutgoing }
      return withdrawal
        ? { title: r.withdrawalResumed, description: r.withdrawalResumedDescription }
        : { title: r.paymentConfirmed, description: r.paymentConfirmedDescription }
    }
    case "contactAdded": {
      const { tag, address } = event.data
      const who = tag ? taggedPayerName(tag, contacts) : shortenAddressSm(address)
      return {
        title: copy.contactAdded.title,
        description: fmt(copy.contactAdded.description, { who }),
      }
    }
    case "claimReversed":
      return {
        title: copy.paylink.claimReverted,
        description: copy.paylink.claimRevertedDescription,
      }
    case "reclaimable":
      return {
        title: copy.paylink.reclaimable,
        description: fmt(copy.paylink.reclaimableDescription, {
          amount: paylinkAmount(about.link),
        }),
      }
    case "migrationResiduals":
      return {
        title: copy.migration.residuals,
        description: event.data.items.map(itemNote).join(" · "),
      }
    case "migrationRun":
      return { title: copy.migration.run, description: copy.migration[event.data.stop] }
  }
}

export interface ClaimSources {
  methods: readonly PayMethod[]
  splits: readonly SplitRecord[]
  contacts: readonly ContactRow[]
}

export function claimPayer(request: PaymentRequest, claims: ClaimSources): string | undefined {
  const { split } = request
  const payer = split
    ? claims.splits.find((s) => s.index === split.index)?.shares[split.share]?.payer
    : request.contactTag
    ? { tag: request.contactTag }
    : undefined
  if (!payer || "open" in payer) return undefined
  return "tag" in payer ? taggedPayerName(payer.tag, claims.contacts) : payer.name
}

function claimedPaidText(request: PaymentRequest, claims?: ClaimSources): NotificationText {
  const words = copy.claimedPaid
  const who = (claims && claimPayer(request, claims)) ?? words.someone
  const any = (request.amountAtomic ?? "0") === "0"
  const way = claims?.methods.find((m) => m.id === request.claimedPaid?.method)
  const method = way && payWayInline(way)
  const { note } = request
  const title = any
    ? fmt(words.anyAmount, { who })
    : fmt(words.title, { who, amount: shareRequestAmount(request) })
  return {
    title,
    toast: title,
    description:
      method && note
        ? fmt(words.byFor, { method, note })
        : method
        ? fmt(words.by, { method })
        : note
        ? fmt(words.for, { note })
        : words.check,
  }
}

export const toastLine = (text: NotificationText): string =>
  text.toast ?? fmt(copy.panel.toast, text)

export function notificationText(
  entry: Pick<NotificationEntry, "about">,
  bridge?: BridgeChains,
  claims?: ClaimSources,
  units?: AssetUnits,
  clock?: ArrivalClock,
): NotificationText {
  const { about } = entry
  const contacts = claims?.contacts ?? []
  switch (about.kind) {
    case "bridgeLive":
      return bridgeLive(about, units, clock)
    case "bridgeEnded":
      return bridgeEnded(about, units)
    case "upgradeRun": {
      const { run, done, value } = about
      const n = run.legs.length
      if (!done)
        return {
          title: copy.bridge.upgrading,
          description:
            value === undefined
              ? fmt(copy.upgrade.arrivedUnpriced, { arrived: run.arrived, total: n })
              : fmt(copy.upgrade.arrived, {
                  figure: dollars(value),
                  arrived: run.arrived,
                  total: n,
                }),
        }
      if (value === undefined)
        return {
          title: copy.bridge.upgradeComplete,
          description:
            n === 1
              ? copy.upgrade.oneTransferUnpriced
              : fmt(copy.upgrade.transfersUnpriced, { count: n }),
        }
      const figure = dollars(value)
      return {
        title: copy.bridge.upgradeComplete,
        description:
          n === 1
            ? fmt(copy.upgrade.oneTransfer, { figure })
            : fmt(copy.upgrade.transfers, { figure, count: n }),
      }
    }
    case "registrationLive":
      return registrationLive(about)
    case "previousMove":
      return {
        title: copy.previousMove[about.state],
        description: copy.previousMove[`${about.state}Description`],
      }
    case "backupAdd": {
      const words = copy.backupAdd
      if (!about.outcome)
        return {
          title: about.waiting === "you" ? words.you : words.live,
          description: fmt(words.step, {
            counter: stepCounter(about),
            row: about.waiting === "delayed" ? words.delayed : rowLabels(about)[about.step - 1]!,
          }),
        }
      return { title: words[about.outcome], description: words[`${about.outcome}Description`] }
    }
    case "bridgeInEnded":
    case "paymentBridgeEnded":
      return bridgeInEnded(about, contacts, bridge, units)
    case "registrationEnded":
      return about.registered
        ? {
            title: fmt(copy.registration.registered, { tag: about.tag }),
            description: copy.registration.registeredDescription,
          }
        : {
            title: copy.registration.failed,
            description: fmt(copy.registration.failedDescription, { tag: about.tag }),
          }
    case "receive":
      return {
        title: copy.receive.title,
        description: fmt(copy.receive.description, {
          amount: dollars(about.tx.amountAtomic, about.tx.token.decimals),
          from: receiveFrom(about.tx, contacts),
        }),
      }
    case "incomingRequest": {
      const { request } = about
      const amount = shareRequestAmount(request)
      return {
        title:
          request.status === "fulfilled"
            ? fmt(shareCopy.paid, { amount })
            : fmt(copy.incomingRequest.asked, {
                name: taggedPayerName(request.contactTag, contacts),
                amount,
              }),
        description: request.note ?? "",
      }
    }
    case "claimedPaid":
      return claimedPaidText(about.request, claims)
    case "paylinkClaimed": {
      const { link } = about
      const to = link.flavor !== "direct" && link.to ? fmt(copy.paylink.to, { to: link.to }) : ""
      return {
        title: copy.paylink.claimed,
        description: fmt(copy.paylink.claimedDescription, { amount: paylinkAmount(link), to }),
      }
    }
    case "operation":
      return operationText(about.record, FAILURE_WORDS)
    case "oldVersionWithdrawal": {
      const { record } = about
      const words = copy.oldVersionWithdrawal
      return {
        title: words[record.phase],
        description:
          record.phase === "failed"
            ? words.failedDescription
            : fmt(words.description, {
                amount: usdAtomicFloor(withdrawalSent(record)),
                to: shortL1Addr(record.to),
              }),
      }
    }
    case "bugReportFixed": {
      const { text } = about.report
      return {
        title: copy.bugReport.fixed,
        description: fmt(copy.bugReport.fixedDescription, {
          text: text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS - 1)}…` : text,
        }),
      }
    }
    case "event":
      return eventText(about, contacts)
  }
}
