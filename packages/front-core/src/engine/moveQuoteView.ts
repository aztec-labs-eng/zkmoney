/**
 * What a move between Main and Savings takes, lands and costs, from its state and what the view
 * reads: the vaults it goes through, MAX, the limit, the quote, the payback and the terms.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { assetUsd } from "../core/services/holdings/holdingFigures"
import { savingsPaybackYears, savingsVaultSwapGain } from "../core/services/savings/savingsMath"
import type { SavingsMoveEta } from "../core/services/savings/savingsMoveEta"
import type { SavingsDirection } from "../core/services/savings/types"
import type { BalanceView } from "./balances"
import type { HoldingLine } from "./holdings"
import { holdingRow, type HoldingRowView } from "./holdingRows"
import type { MoveQuote } from "./moveTransition"
import {
  moveInLine,
  moveLine,
  moveLines,
  type SavingsLine,
  type SavingsLineFigures,
  type SavingsPosition,
} from "./savingsLine"

/** The sheet says how long a move in takes to earn back its fee, and warns past a year. */
const PAYBACK_WARNING_YEARS = 1

/** A move's quote as the sheet shows it, in DAI: what leaves the source, what lands, the fee. */
export interface SheetQuote {
  /** What the source burns: DAI moving in, shares moving out. */
  amount: bigint
  value: bigint
  net: bigint
  fee: bigint
  quote: MoveQuote
}

/** `assetDecimals`: the vault's asset's, which the quote's vault side is in. */
export function sheetQuote(
  direction: SavingsDirection,
  amount: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const usd = (assets: bigint) => assetUsd(assets, { assetDecimals })
  const value = direction === "in" ? amount : usd(quote.expectedOut)
  const net = direction === "in" ? usd(quote.conversionOut) : quote.conversionOut
  return { amount, value, net, fee: value - net, quote }
}

/**
 * A swap's quote as the sheet shows it: `value`, the shares' worth, leaves; what the destination
 * takes in, in its asset of `assetDecimals`, lands.
 */
export function vaultSwapSheetQuote(
  amount: bigint,
  value: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const net = assetUsd(quote.conversionOut, { assetDecimals })
  return { amount, value, net, fee: value - net, quote }
}

const NO_TARGETS: readonly string[] = []

/** The shares worth `value` dollars, at the position's dollar value; every share for all of it. */
export function sharesFor(
  position: Pick<SavingsPosition, "shares" | "value">,
  value: bigint,
): bigint {
  if (position.value === 0n || value >= position.value) return position.shares
  return (value * position.shares) / position.value
}

/** Why a quote could not price the move: `fee`, in dollars, the tips it refused for exceeding the burn. */
export interface MoveQuoteError {
  fee?: bigint
}

/** The part of a move's state its quote reads. */
export interface MoveQuoteState {
  /** The direction the flow opened in. */
  direction: SavingsDirection
  /** The vault the move goes through, picked from its details or from the sheet. */
  chosen?: string
  /** The vault a move out switches into; Main Account without one. */
  into?: string
  /** The amount field's text, and whether MAX holds it. */
  amount: { text: string; maxed: boolean }
  /** The last quote answered, for the ask `key` names: under the current ask, what a send burns. */
  priced?: { key: string; quote?: SheetQuote; error?: MoveQuoteError }
  /** A quote of the current ask is out. */
  quoting: boolean
  /** The vault whose terms were accepted: one provider's terms never stand for another's. */
  acceptedFor?: string
}

/** The limit a move breaks: Main's withdrawal limits, or the network's maximum per burn. */
export type MoveLimitProblem = "public" | "protocol" | "valuation"

/** The rules the platform supplies until they move below it. */
export interface MoveRules {
  /** The typed figure in DAI base units; undefined while it is empty, invalid or zero. */
  amountAtomic(text: string): bigint | undefined
  /** MAX's text: `atomic` floored to the cent, so it can never overspend. */
  floorToCents(atomic: bigint, decimals: number): string
  /** The first of Main's withdrawal limits a burn of `debitAtomic` breaks. */
  withdrawalLimitProblem(
    debitAtomic: bigint,
    txAmountCap: bigint | undefined,
  ): MoveLimitProblem | undefined
  /** The most a withdrawal of `spendableAtomic` takes within Main's limits. */
  withdrawalMaxAtomic(spendableAtomic: bigint, txAmountCap: bigint | undefined): bigint | undefined
  /** A move out's limit: the network's maximum per burn, on the shares it burns. */
  sharesBurnLimitProblem(
    sharesAtomic: bigint,
    txAmountCap: bigint | undefined,
  ): MoveLimitProblem | undefined
  /** The most shares one move out burns. */
  sharesBurnMax(shares: bigint, txAmountCap: bigint | undefined): bigint
}

/** What the view reads besides the flow's state. `Words` is what the profile says of a holding. */
export interface MoveInputs<Words extends { new?: boolean }> {
  savings: SavingsLine
  words: Readonly<Record<string, Words>>
  /** The vaults each line's shares can swap into. */
  vaultSwapTargets: ReadonlyMap<string, readonly string[]>
  wallet: Pick<BalanceView, "main" | "readThisSession">
  /** Main's `TX_AMOUNT_CAP()`; undefined until read. */
  txAmountCap?: bigint
  /** The `TX_AMOUNT_CAP()` of the line the move goes through; undefined until read. */
  savingsCap?: bigint
  /** How long a move confirmed now takes, door to door; undefined while the timing loads. */
  eta?: SavingsMoveEta
  rules: MoveRules
}

/** What a quote of the move prices: its key, and everything its read and its figures take. */
export interface MoveAsk {
  /** The lines are in it: a quote of one route never prices another. */
  key: string
  direction: SavingsDirection
  burnAtomic: bigint
  /** A move in pays its fee on top, so Savings receives what was typed. */
  feeOnTop: boolean
  line?: HoldingLine
  picked?: SavingsLineFigures
  intoFigures?: SavingsLineFigures
  position: SavingsPosition | null
  worth?: bigint
  assetDecimals: number
}

/** The one problem the amount step shows: `entry` is the typed figure's own, else the quote's. */
export type MoveProblem = "noTerms" | "overVault" | "overspent" | "feeOverspent" | "entry"

export interface MoveQuoteView<Words> {
  /** Out for an account whose lines take no move in, however the flow opened. */
  direction: SavingsDirection
  line?: HoldingLine
  /** The line the move goes through, as a row. */
  row?: HoldingRowView<Words>
  /** The lines the move can go through. */
  choices: HoldingRowView<Words>[]
  /** The lines a move out of `line` can switch into. */
  destinations: readonly SavingsLineFigures[]
  intoFigures?: SavingsLineFigures
  intoRow?: HoldingRowView<Words>
  /** The vault whose terms the move accepts: the one a move in or a switch puts funds into. */
  termsRow?: HoldingRowView<Words>
  assetDecimals?: number
  /** What the source holds, in dollars. */
  available: bigint
  availableKnown: boolean
  /** MAX's text; undefined while there is nothing to move. */
  maxAmount?: string
  /** The amount field's text: MAX's while it holds. */
  text: string
  /** What the burn removes: DAI moving in, shares moving out. */
  burnAtomic?: bigint
  /** The route and the burn a quote prices: `priced` keeps the answer under it. */
  key: string
  feeOnTop: boolean
  overspent: boolean
  /** Main's balance does not cover the quote's amount, the typed figure and the fee on top. */
  feeOverspent: boolean
  /** The limit the move breaks, which Use maximum resolves. */
  limitNotice?: MoveLimitProblem
  problem?: MoveProblem
  /** The current ask's last answer: its quote, or why it could not be priced. */
  current?: { quote?: SheetQuote; error?: MoveQuoteError }
  quoted?: SheetQuote
  quoting: boolean
  /** The yearly rates at `RATE_SCALE` of the line, and of the vault a switch lands in. */
  rate?: bigint
  intoRate?: bigint
  /** The years a move in takes to earn back its fee, and whether that is slow. */
  payback?: number
  slowPayback: boolean
  /** What a switch gains; undefined when the vault it lands in earns less. */
  gain?: ReturnType<typeof savingsVaultSwapGain>
  eta?: SavingsMoveEta
  /** The review can be confirmed: its quote is in and passes every check. */
  valid: boolean
  accepted: boolean
  /** The terms of the vault the funds go into are not yet accepted. */
  termsNeeded: boolean
  /** What a quote prices now; undefined while the move cannot be priced. */
  ask?: MoveAsk
}

/** The line a move goes through, and the direction it takes. */
export function selectMoveLine(
  s: Pick<MoveQuoteState, "direction" | "chosen">,
  savings: SavingsLine,
): { direction: SavingsDirection; picked?: SavingsLineFigures } {
  // Lines the profile no longer lists only let their shares leave.
  const exitOnly = !moveInLine(savings) && savings.lines.length > 0
  const direction: SavingsDirection = exitOnly ? "out" : s.direction
  return { direction, picked: moveLine(savings, direction, s.chosen) }
}

/** A move's figures and checks, the first problem that applies, and the ask its quote prices. */
export function selectMoveQuote<Words extends { new?: boolean }>(
  s: MoveQuoteState,
  inputs: MoveInputs<Words>,
): MoveQuoteView<Words> {
  const { savings, words, wallet, txAmountCap, savingsCap, rules } = inputs
  const { direction, picked } = selectMoveLine(s, savings)
  const line = picked?.line
  // Named without waiting for every line's shares: a move in needs none of them.
  const row = picked && holdingRow(picked, words)
  const through = moveLines(savings, direction)
  const choices = through.map((figures) => holdingRow(figures, words))
  const position = picked?.position ?? null
  // The vaults a move out of the line can swap into, as the engine offers them.
  const targets =
    direction === "out" && line ? inputs.vaultSwapTargets.get(line.id) ?? NO_TARGETS : NO_TARGETS
  const destinations = savings.lines.filter((figures) => targets.includes(figures.line.id))
  const intoFigures = destinations.find((figures) => figures.line.id === s.into)
  const intoRow = intoFigures && holdingRow(intoFigures, words)
  const termsRow = direction === "in" ? row : intoRow
  // A vault without words for its provider's terms takes no funds.
  const unworded = termsRow !== undefined && termsRow.words === undefined
  const assetDecimals = intoFigures
    ? intoFigures.price?.assetDecimals
    : position?.assetDecimals ?? picked?.price?.assetDecimals
  // What the shares are worth, in dollars like the typed figure.
  const worth = position ? assetUsd(position.value, position) : undefined
  // Funds going into a vault need its terms accepted, each time; a move out is the user's own
  // funds coming back.
  const accepted = termsRow !== undefined && s.acceptedFor === termsRow.id
  const termsNeeded = (direction === "in" || intoRow !== undefined) && !accepted

  const available = direction === "in" ? wallet.main?.atomic ?? 0n : worth ?? 0n
  const availableKnown = direction === "in" ? wallet.readThisSession : position !== null
  const maxShares = position ? rules.sharesBurnMax(position.shares, savingsCap) : undefined
  // MAX moving in stops at Main's withdrawal limit; moving out, at the per-burn share maximum.
  const maxValue =
    direction === "in"
      ? rules.withdrawalMaxAtomic(available, txAmountCap) ?? 0n
      : position && worth !== undefined && maxShares !== undefined && position.shares > 0n
      ? (worth * maxShares) / position.shares
      : available
  // MAX shows the balance to the cent, rounded down; while it stands, the move takes the whole
  // balance, so a move out leaves no share behind and a move in none of the DAI past the cent.
  const maxAmount =
    availableKnown && maxValue > 0n ? rules.floorToCents(maxValue, DEFAULT_DECIMALS) : undefined
  const { maxed } = s.amount
  const text = maxed && maxAmount !== undefined ? maxAmount : s.amount.text
  const valueAtomic = rules.amountAtomic(text)
  // What the burn removes: DAI moving in, shares moving out.
  const burnAtomic =
    maxed && maxAmount !== undefined
      ? direction === "in"
        ? maxValue
        : maxShares
      : valueAtomic === undefined
      ? undefined
      : direction === "in"
      ? valueAtomic
      : position && worth !== undefined
      ? sharesFor({ shares: position.shares, value: worth }, valueAtomic)
      : undefined
  // A move in pays its fee on top, so Savings receives what was typed; MAX has nothing on top.
  const feeOnTop = direction === "in" && !maxed
  const overspent = availableKnown && valueAtomic !== undefined && valueAtomic > available
  // A move out takes one vault's shares; past them, another vault that holds some may cover it.
  const heldElsewhere =
    direction === "out" && through.some((figures) => figures.line.id !== line?.id)
  // The limit a withdrawal of this burn meets: Main's on the DAI moving in, the per-burn maximum on
  // the shares moving out.
  const limitProblem =
    burnAtomic === undefined
      ? undefined
      : direction === "in"
      ? rules.withdrawalLimitProblem(burnAtomic, txAmountCap)
      : rules.sharesBurnLimitProblem(burnAtomic, savingsCap)
  // The lines are in the key: a quote of one route never prices another.
  const key =
    burnAtomic === undefined
      ? ""
      : `${line?.id}:${intoFigures?.line.id ?? direction}:${burnAtomic}:${feeOnTop ? "top" : "off"}`
  const ask =
    !key ||
    burnAtomic === undefined ||
    burnAtomic <= 0n ||
    overspent ||
    unworded ||
    assetDecimals === undefined
      ? undefined
      : {
          key,
          direction,
          burnAtomic,
          feeOnTop,
          line,
          picked,
          intoFigures,
          position,
          worth,
          assetDecimals,
        }

  const current = s.priced?.key === key ? s.priced : undefined
  const quoted = current?.quote
  const { quoting } = s
  // Once priced, what Main burns is the quote's amount: the typed figure plus the fee on a move in.
  const feeOverspent =
    feeOnTop && availableKnown && quoted !== undefined && quoted.amount > available
  const grossLimitProblem =
    feeOnTop && quoted !== undefined
      ? rules.withdrawalLimitProblem(quoted.amount, txAmountCap)
      : undefined
  // One problem shows at a time, the first that applies.
  const limitNotice =
    unworded || overspent || feeOverspent ? undefined : limitProblem ?? grossLimitProblem
  const problem: MoveProblem | undefined = unworded
    ? "noTerms"
    : overspent && heldElsewhere
    ? "overVault"
    : overspent
    ? "overspent"
    : feeOverspent
    ? "feeOverspent"
    : limitNotice
    ? undefined
    : "entry"
  const rate = row?.rate
  const payback =
    direction === "in" && quoted && rate !== undefined
      ? savingsPaybackYears(quoted.net, quoted.fee, rate)
      : undefined
  const intoRate = intoRow?.rate
  const gain =
    quoted && rate !== undefined && intoRate !== undefined
      ? savingsVaultSwapGain(quoted.net, quoted.fee, rate, intoRate)
      : undefined
  const valid =
    line !== undefined &&
    !unworded &&
    burnAtomic !== undefined &&
    burnAtomic > 0n &&
    !overspent &&
    !feeOverspent &&
    !limitProblem &&
    !grossLimitProblem &&
    quoted !== undefined &&
    !quoting

  return {
    direction,
    line,
    row,
    choices,
    destinations,
    intoFigures,
    intoRow,
    termsRow,
    assetDecimals,
    available,
    availableKnown,
    maxAmount,
    text,
    burnAtomic,
    key,
    feeOnTop,
    overspent,
    feeOverspent,
    limitNotice,
    problem,
    current,
    quoted,
    quoting,
    rate,
    intoRate,
    payback,
    slowPayback: payback !== undefined && payback > PAYBACK_WARNING_YEARS,
    gain,
    eta: inputs.eta,
    valid,
    accepted,
    termsNeeded,
    ask,
  }
}
