import { useMemo, useRef, useState, type ReactNode } from "react"
import { parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  bestEffort,
  savingsVaultSwapGain,
  termsAtDates,
  termsStanding,
  UNREAD,
  type MoveDirection,
  type SavingsMoveTiming,
  WalletError,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  AccountIcon,
  FactBox,
  GlassCircleButton,
  Icon,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import type { PickerItem } from "../../parts/PickerList/PickerList"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { useAnalytics } from "../../../lib/analytics"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  usdAtomic,
  usdAtomicFloor,
  usdFigure,
} from "../../parts/format"
import { useProvingOutcome } from "../../parts/hooks"
import { Modal } from "../../parts/Modal"
import flowCopy from "../../parts/flow/flow.copy"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { Warning } from "../../parts/Warning"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { SavingsTermsAccept } from "../SavingsTerms/SavingsTerms"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import { ProtocolFeeNote } from "../../withdraw/withdrawQuote"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import { LimitNotice } from "../../limits/publicLimit"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import { moveOperationId } from "@obsidion/wallet-features/flows/savings/movesSession"
import type { MovePriceRequest } from "@obsidion/wallet-features/flows/savings/movePrice"
import {
  savingsMoveDirection,
  savingsMoveDraft,
  savingsMoveProblems,
  type SavingsMoveInput,
  type SavingsMoveProblem,
} from "@obsidion/wallet-features/flows/savings/moveRules"
import { holdingRow, type HoldingRowView, moveLine, moveLines } from "@obsidion/front-core"
import type { HoldingWords } from "../../../config/env"
import { MoveSide, vaultPickerItem } from "../MoveSide/MoveSide"
import { COIN, holdingFace } from "../HoldingLineRow/HoldingLineRow"
import { moveNowEta } from "@obsidion/front-core"
import { etaPhrase, savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
import { useSavingsMoveTiming } from "@obsidion/wallet-features/flows/savings/useSavingsMoveTiming"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { acceptTerms, useTermsDates } from "@obsidion/wallet-features/flows/useTermsDates"
import { useSession, useOpenSession } from "../../../session/session"
import styles from "./MoveFundsSheet.module.css"
import copy from "@obsidion/wallet-features/savings/MoveFundsSheet/MoveFundsSheet.copy"
import { fmt } from "../../../lib/fmt"
import { usdFigureGrouped } from "@obsidion/wallet-features/limits/publicLimitWords"

const QUOTE_DEBOUNCE_MS = 400

/** What the confirm step says a move takes while the live timing has not loaded. */
const FALLBACK_ESTIMATE = copy.fallbackEstimate

/** The whole journey for a move confirmed now: the estimator's submitting phase, from this moment. */
function moveEstimate(timing: SavingsMoveTiming | undefined, nowMs: number): string {
  const eta = timing && moveNowEta(timing, nowMs)
  return eta ? savingsEtaCopy(eta) : FALLBACK_ESTIMATE
}

const NO_TARGETS: readonly string[] = []

/** The "Move to" picker's id for Main Account; a holding id never takes it. */
const MAIN = "main"

/** A vault by the profile's name for it, else its asset's. */
const vaultName = (vault: HoldingRowView<HoldingWords> | undefined) =>
  vault?.words?.rateName ??
  (vault?.symbol === undefined ? copy.savings : fmt(copy.vaultName, { symbol: vault.symbol }))

/** Why a move has no price: the fee its tips would take, in dollars, or that the fee is unavailable. */
const priceProblem = (fee: bigint | undefined): string =>
  fee === undefined ? quoteCopy.feeUnavailable : fmt(copy.feeNotCovered, { fee: usdAtomic(fee) })

/** The amount step's line for a move's first problem; a limit shows as its own notice. */
function problemLine(problem: SavingsMoveProblem): { text: string; testId?: string } | undefined {
  switch (problem.kind) {
    case "noTerms":
      return { text: copy.noTerms, testId: "move-no-terms" }
    case "overVault":
      return { text: copy.overVault, testId: "move-other-vault" }
    case "overspent":
      return { text: copy.overspent }
    case "feeOverspent":
      return { text: fmt(copy.feeOverspent, { amount: usdAtomic(problem.amount) }) }
    case "limit":
      return undefined
    case "price":
      return { text: priceProblem(problem.fee) }
  }
}

/** How deep each phase sits, so a step back swaps the other way. */
const PHASE_DEPTH = { amount: 0, confirm: 1, working: 2 } as const

/**
 * Amount entry, review and the sponsored burn of a move between Main and Savings. The typed
 * figure is what leaves the source; the fee comes out of it and the rest lands. The passkey
 * ceremony is the last beat needing the user: `OperationHandOff` then closes the sheet while the
 * proof and the send carry on under the bell. Cancel is honored only while the burn is still building.
 */
export function MoveFundsSheet({
  direction: initialDirection,
  initialAmount = "",
  holdingId,
  onBack,
  onClose,
}: {
  direction: MoveDirection
  initialAmount?: string
  /** The vault the move goes through, picked from its details. */
  holdingId?: string
  /** Back from the amount step, to the sheet that opened the move. */
  onBack?: () => void
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const txAmountCap = useTxAmountCap(session)
  const savings = useStore(session.savingsLine)
  const [way, setWay] = useState(initialDirection)
  const direction = savingsMoveDirection(savings, way)
  // Lines the profile no longer lists only let their shares leave.
  const exitOnly = savingsMoveDirection(savings, "in") === "out"
  const [chosen, setChosen] = useState(holdingId)
  const [amount, setAmount] = useState(initialAmount)
  const parsed = parseAmount(amount)
  const valueAtomic =
    !amountError(amount) && parsed > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : undefined
  const picked = moveLine(savings, direction, chosen)
  const line = picked?.line
  // Named without waiting for every line's shares: a move in needs none of them.
  const { holdingCopy } = session.page.config
  const row = picked && holdingRow(picked, holdingCopy)
  // The vaults a move out of the line can swap into, as the engine offers them.
  const targets = useStore(session.vaultSwapTargets, (all) =>
    direction === "out" && line ? all.get(line.id) ?? NO_TARGETS : NO_TARGETS,
  )
  const destinations = savings.lines.filter((figures) => targets.includes(figures.line.id))
  const [into, setInto] = useState<string>()
  const intoFigures = destinations.find((figures) => figures.line.id === into)
  const intoRow = intoFigures && holdingRow(intoFigures, holdingCopy)
  // The vault whose terms the move accepts: the one a move in or a switch puts funds into, at the
  // newest date its provider's pages carry.
  const termsRow = termsAtDates(direction === "in" ? row : intoRow, useTermsDates(session.page))
  const savingsCap = useStore(
    line ? session.page.chain.txAmountCap(line.held.portal as Address) : UNREAD,
    (state) => (state.status === "ready" ? state.value : undefined),
  )
  const wallet = useStore(session.balances.view)
  const [maxed, setMaxed] = useState(false)
  const [phase, setPhase] = useState<keyof typeof PHASE_DEPTH>("amount")
  /** The move the rail refused at a changed quote, and its burn to price again as it stands. */
  const [requote, setRequote] = useState<{ request: MovePriceRequest; again: MovePriceRequest }>()
  /** Why the review shows figures other than the ones confirmed. */
  const [requoted, setRequoted] = useState<string>()
  // Funds going into a vault need its terms accepted, here or on an earlier move into it; a move
  // out is the user's own funds coming back. Kept by that vault: one provider's terms never stand
  // for another's.
  const standing = useStore(session.termsAcceptances.view, ({ records }) =>
    termsStanding(records, termsRow),
  )
  const remembered = standing === "accepted"
  const [acceptedFor, setAcceptedFor] = useState<string>()
  const accepted = termsRow !== undefined && (remembered || acceptedFor === termsRow.id)
  const termsNeeded = (direction === "in" || intoRow !== undefined) && !accepted
  const left = useRef(false)
  const outcome = useProvingOutcome("savings")
  const busy = useUserFlowActive(useSession())
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(phase === "confirm")
  const timing = useSavingsMoveTiming(session)
  const now = useStore(session.page.wallClock)

  const from = direction === "in" ? copy.main : copy.savings
  const intoSymbol = intoRow?.symbol
  const to =
    direction === "in" || (intoRow && intoSymbol === undefined)
      ? copy.savings
      : intoSymbol !== undefined
      ? fmt(copy.vaultName, { symbol: intoSymbol })
      : copy.main
  const moveInput: SavingsMoveInput = {
    direction,
    savings,
    picked,
    into: intoFigures,
    main: wallet.readThisSession ? wallet.main?.atomic ?? 0n : undefined,
    mainCap: txAmountCap,
    sharesCap: savingsCap,
    terms: termsRow,
    amount: valueAtomic,
    maxed,
  }
  const {
    available,
    max,
    burn: burnAtomic,
    feeOnTop,
    priceable,
    assetDecimals,
    swapValue,
  } = savingsMoveDraft(moveInput)
  // MAX shows the balance to the cent, rounded down; while it stands, the move takes the whole
  // balance, so a move out leaves no share behind and a move in none of the DAI past the cent.
  const maxAmount = max === undefined ? undefined : floorToCents(max, DEFAULT_DECIMALS)
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)
  // The lines are in the request: a quote of one route never prices another.
  const lineId = line?.id
  const intoId = intoFigures?.line.id
  const request = useMemo<MovePriceRequest | undefined>(
    () =>
      lineId === undefined || burnAtomic === undefined || !priceable || assetDecimals === undefined
        ? undefined
        : {
            line: lineId,
            direction,
            burn: burnAtomic,
            feeOnTop,
            assetDecimals,
            ...(intoId === undefined ? {} : { into: { line: intoId, value: swapValue } }),
          },
    [lineId, intoId, swapValue, direction, burnAtomic, feeOnTop, assetDecimals, priceable],
  )
  const price = useLookup(
    requote && requote.request === request ? requote.again : request,
    session.movePrice,
    { delayMs: QUOTE_DEBOUNCE_MS },
  )
  const quoting = price.status === "waiting"
  const quoted = price.status === "answered" ? price.value : undefined
  const problems = savingsMoveProblems(moveInput, price)
  // One problem shows at a time, the first that applies.
  const first = problems[0]
  const limitNotice = first?.kind === "limit" ? first.limit : undefined
  const typedError = amountError(amount)
  const problem = first ? problemLine(first) : typedError ? { text: typedError } : undefined
  const refused = problems.find((p) => p.kind === "price")
  const priceError = refused && priceProblem(refused.fee)
  // The review names a shortfall before the fee or with it.
  const overspent = problems.some(
    (p) => p.kind === "overspent" || p.kind === "overVault" || p.kind === "feeOverspent",
  )
  const rate = row?.rate
  const intoRate = intoRow?.rate
  const gain =
    quoted && rate !== undefined && intoRate !== undefined
      ? savingsVaultSwapGain(quoted.net, rate, intoRate)
      : undefined
  // A swap names both rates: what it gains, or that the vault it lands in earns less.
  const rateNote =
    !quoted || rate === undefined || intoRate === undefined
      ? undefined
      : gain === undefined
      ? fmt(copy.switchNote.lower, { from: apyPercent(rate), to: apyPercent(intoRate) })
      : fmt(copy.switchNote.higher, {
          from: apyPercent(rate),
          to: apyPercent(intoRate),
          amount: usdAtomicFloor(quoted.net),
          gain: usdAtomic(gain),
        })
  // Names a vault under Savings' side of the review; a swap heads each side with its vault.
  const vaultFact = (vault: typeof row) => {
    const vaultSwapping = intoRow !== undefined
    const named = [
      vault?.symbol,
      vaultSwapping ? undefined : vault?.words?.rateName,
      vault?.rate === undefined ? undefined : fmt(copy.rate, { apy: apyPercent(vault.rate) }),
    ]
      .filter((part) => part !== undefined)
      .join(copy.separator)
    return (
      <span className={styles.side}>
        <b>{vaultSwapping ? vaultName(vault) : copy.savings}</b>
        {named && <small>{named}</small>}
      </span>
    )
  }
  const savingsFact = vaultFact(row)
  const valid =
    line !== undefined &&
    burnAtomic !== undefined &&
    burnAtomic > 0n &&
    problems.length === 0 &&
    quoted !== undefined &&
    !quoting
  const typedUsd = usdFigure(String(Number.isFinite(parsed) ? parsed : 0))
  // While a quote is in flight the route's last figures stay, shimmering, as Withdraw's fee does.
  const route = `${direction}:${lineId ?? ""}:${intoId ?? ""}`
  const [last, setLast] = useState<{ route: string; quote: NonNullable<typeof quoted> }>()
  if (quoted && (last?.quote !== quoted || last.route !== route)) setLast({ route, quote: quoted })
  const shownQuote = quoted ?? (quoting && last?.route === route ? last.quote : undefined)
  const loading = (text: string) => (
    <span className="ww-available" aria-busy="true">
      {text}
    </span>
  )
  const quoteFigure =
    (format: (value: bigint) => string) =>
    (value: bigint | undefined): ReactNode =>
      quoting
        ? loading(value === undefined ? flowCopy.feeZero : format(value))
        : value === undefined
        ? copy.noFigure
        : format(value)
  const figure = quoteFigure(usdAtomicFloor)
  const exact = quoteFigure(usdAtomic)

  // Both amount steps show these alike.
  const limitLine = limitNotice && (
    <LimitNotice
      operation="move"
      problem={limitNotice}
      maximum={maxAmount && usdFigureGrouped(maxAmount)}
      onUseMaximum={maxAmount ? () => setMaxed(true) : undefined}
    />
  )
  const protocolFee = (
    <ProtocolFeeNote
      fee={shownQuote?.quote.withdrawalFee}
      beneficiary={shownQuote?.quote.feeBeneficiary}
    />
  )

  // The protocol fee's line, under the L1 fee it is part of; none with no such fee.
  const feeNote = shownQuote?.quote.withdrawalFee ? protocolFee : undefined
  // What the move costs in all on a move in, or what lands on a move out.
  const total = (format: (value: bigint | undefined) => ReactNode) =>
    feeOnTop
      ? { label: fmt(copy.pays, { account: from }), value: format(shownQuote?.value) }
      : {
          label: fmt(copy.receives, { account: to }),
          value:
            shownQuote === undefined && !quoting ? copy.noFigure : <>≈ {figure(shownQuote?.net)}</>,
        }
  const run = async () => {
    if (!valid || quoted === undefined || !line) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    const operationId = moveOperationId()
    try {
      if (termsRow) await acceptTerms(session, termsRow)
      const moves = await session.moveCommands?.ready()
      if (!moves) throw new WalletError("account.locked", "moves need a signed-in account")
      if (intoFigures) {
        const toId = intoFigures.line.id
        await moves.vaultSwap(line.id, toId, quoted.amount, operationId, quoted.quote)
      } else {
        const move = direction === "in" ? moves.add : moves.withdraw
        await move(line.id, quoted.amount, operationId, quoted.quote)
      }
      outcome.finish()
      if (!left.current) onClose()
    } catch (e) {
      if (isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      if (e instanceof WalletError && e.code === "move.quoteChanged") {
        if (left.current) return
        const entry = intoFigures
          ? session.vaultSwapQuote?.(line.id, intoFigures.line.id, quoted.amount)
          : session.moveQuote?.(line.id, direction, quoted.amount)
        entry?.refresh()
        if (request) {
          const again = { ...request, requote: quoted.amount }
          const next = await bestEffort("unknown", session.movePrice(again).read())
          if (next) {
            setRequote({ request, again })
            setRequoted(fmt(copy.quoteChanged, { fee: usdAtomic(next.fee) }))
          }
        }
        setPhase("confirm")
        return
      }
      actionFailed(analytics.fireEvent, "savings:move", e)
      if (left.current) return
      session.page.platform.errors.report(e, "savings:move")
      setPhase("confirm")
    }
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }
  const dismiss = phase === "working" ? undefined : onClose
  const back =
    phase === "confirm"
      ? busy
        ? undefined
        : () => setPhase("amount")
      : phase === "amount"
      ? onBack
      : undefined
  const title = copy.title.route
  const pickSource = (id: string) => {
    setChosen(id)
    // A destination the new source cannot swap into is dropped, not kept for later.
    if (into && !session.vaultSwapTargets.get().get(id)?.includes(into)) setInto(undefined)
    setMaxed(false)
  }
  const pickDestination = (id: string) => setInto(id === MAIN ? undefined : id)
  const toIn = () => {
    setWay("in")
    setInto(undefined)
    setMaxed(false)
    if (chosen !== undefined && !moveLine(savings, "in", chosen)) setChosen(undefined)
  }
  const inRows = moveLines(savings, "in")
  const outRows = moveLines(savings, "out")
  const holds = (id: string | undefined) => outRows.some((figures) => figures.line.id === id)
  const takes = (id: string | undefined) => inRows.some((figures) => figures.line.id === id)
  const walletIcon = <AccountIcon icon="wallet" />
  const walletDetail = wallet.readThisSession
    ? fmt(copy.walletAvailable, { amount: usdAtomicFloor(wallet.main?.atomic ?? 0n) })
    : undefined
  const walletItem: PickerItem = {
    id: MAIN,
    icon: walletIcon,
    title: copy.main,
    ...(walletDetail === undefined ? {} : { detail: walletDetail }),
  }
  const toRow = (figures: (typeof inRows)[number]) =>
    vaultPickerItem(holdingRow(figures, holdingCopy))
  const walletSide = (
    side: "from" | "to",
    items: readonly PickerItem[],
    onPick: (id: string) => void,
  ) => (
    <MoveSide
      side={side}
      label={copy[side]}
      icon={walletIcon}
      title={copy.main}
      subtitle={walletDetail}
      ring={side === "to"}
      items={items}
      selected={MAIN}
      onPick={onPick}
    />
  )
  const vaultSide = (
    side: "from" | "to",
    vault: HoldingRowView<HoldingWords>,
    items: readonly PickerItem[],
    onPick: (id: string) => void,
  ) => {
    const face = holdingFace(vault)
    return (
      <MoveSide
        side={side}
        label={copy[side]}
        icon={<CoinIcon token={{ icon: face.icon }} size={COIN} />}
        title={fmt(copy.vaultTitle, { title: face.title })}
        rate={face.rate}
        subtitle={face.subtitle}
        ring={side === "to"}
        items={items}
        selected={vault.id}
        onPick={onPick}
      />
    )
  }
  // Savings' side before its vault is read: the move waits on it, and the sheet opens anyway.
  const savingsPending = (
    <MoveSide
      side="to"
      label={copy.to}
      icon={<AccountIcon icon="coins" />}
      title={copy.savings}
      ring
      items={[]}
      selected={undefined}
      onPick={() => {}}
    />
  )
  const fromCard =
    direction === "in"
      ? walletSide("from", [walletItem, ...outRows.map(toRow)], (id) => {
          if (id === MAIN) return
          setWay("out")
          setInto(undefined)
          pickSource(id)
        })
      : row &&
        vaultSide("from", row, [...(exitOnly ? [] : [walletItem]), ...outRows.map(toRow)], (id) =>
          id === MAIN ? toIn() : pickSource(id),
        )
  const toCard =
    direction === "in"
      ? row
        ? vaultSide("to", row, inRows.map(toRow), (id) => {
            setChosen(id)
            setMaxed(false)
          })
        : savingsPending
      : intoRow
      ? vaultSide("to", intoRow, [walletItem, ...destinations.map(toRow)], pickDestination)
      : walletSide("to", [walletItem, ...destinations.map(toRow)], pickDestination)
  // Turns the move around where the engine can make the move the other way.
  const swap =
    direction === "in"
      ? row && holds(row.id)
        ? () => {
            setWay("out")
            setChosen(row.id)
            setInto(undefined)
            setMaxed(false)
          }
        : undefined
      : into === undefined
      ? !exitOnly && takes(row?.id)
        ? toIn
        : undefined
      : row && holds(into) && session.vaultSwapTargets.get().get(into)?.includes(row.id)
      ? () => {
          setChosen(into)
          setInto(row.id)
          setMaxed(false)
        }
      : undefined
  // When the money lands, and the rate it starts earning where it lands in a vault.
  const landing = direction === "in" ? row : intoRow
  const live = timing && moveNowEta(timing, now)
  const eta = live ? etaPhrase(live.seconds) : copy.fallbackEta
  const arrival =
    landing?.rate === undefined
      ? fmt(copy.arrives.plain, {
          account: landing ? vaultName(landing) : direction === "in" ? copy.savings : copy.main,
          eta,
        })
      : fmt(copy.arrives.earning, {
          account: direction === "in" ? copy.savings : vaultName(landing),
          eta,
          apy: apyPercent(landing.rate),
        })

  return (
    <Modal
      variant="bare"
      label={copy.label}
      className={
        phase === "confirm"
          ? `ww-deposit-warning ww-sheet--detail ${styles.sheet}`
          : `ww-deposit-warning ${styles.sheet}`
      }
      step={phase}
      stepDepth={PHASE_DEPTH[phase]}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <SheetHeader
          title={title}
          onBack={back}
          onClose={dismiss}
          backLabel={copy.back}
          closeLabel={copy.close}
        />
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <div className={styles.sides}>
              <span className={styles.sideLabel}>{copy.from}</span>
              {fromCard}
              <GlassCircleButton
                className={styles.swap}
                size={40}
                ariaLabel={copy.swap}
                disabled={!swap}
                onClick={() => swap?.()}
                testId="move-swap"
              >
                <Icon name="arrows-down-up" size={20} />
              </GlassCircleButton>
              <span className={styles.sideLabel}>{copy.to}</span>
              {toCard}
            </div>
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{copy.amountLabel}</span>
              <span>
                {copy.available}{" "}
                <b>
                  {available !== undefined
                    ? usdAtomicFloor(available)
                    : wallet.readThisSession && savings.hydrated
                    ? copy.noFigure
                    : loading(usdAtomicFloor(0n))}
                </b>
              </span>
            </span>
            <label
              className="ww-deposit__input ww-fund__amount zkm-field-focus"
              data-testid="move-amount"
            >
              <span>
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={fmt(copy.amountFrom, { account: from })}
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder="$0.00"
                  value={amount}
                  onChange={(e) => {
                    setMaxed(false)
                    setAmount(decimalInput(e.target.value))
                  }}
                />
                <small>
                  {row?.symbol === undefined || direction === "in"
                    ? typedUsd
                    : fmt(copy.assetUsd, { symbol: row.symbol, usd: typedUsd })}
                </small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!maxAmount}
                  onClick={() => setMaxed(true)}
                >
                  {copy.max}
                </button>
              </span>
            </label>
            {limitLine}
            {problem && (
              <span className="ww-pay__error" data-testid={problem.testId}>
                {problem.text}
              </span>
            )}
            <FactBox
              facts={[{ label: copy.l1Fee, value: figure(shownQuote?.fee), note: feeNote }]}
              summary={[total(figure)]}
            />
            {rateNote && (
              <Warning tone={gain === undefined ? "warning" : "info"} title={rateNote} />
            )}
            <p className={styles.arrival}>{arrival}</p>
          </div>
          <PrimaryGradientButton
            title={copy.review}
            isDisabled={!valid}
            onClick={() => setPhase("confirm")}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "confirm" && (
        <>
          <div className="ww-fund__fields">
            <FactBox
              facts={[
                { label: copy.from, value: direction === "in" ? from : savingsFact },
                {
                  label: copy.to,
                  value: direction === "in" || intoRow ? vaultFact(intoRow ?? row) : to,
                },
                {
                  label: copy.amount,
                  value: exact(feeOnTop ? shownQuote?.net : shownQuote?.value),
                },
                { label: copy.l1Fee, value: exact(shownQuote?.fee), note: feeNote },
              ]}
              summary={[
                total(exact),
                { label: copy.estimatedTime, value: moveEstimate(timing, now) },
              ]}
            />
            {overspent && <span className="ww-pay__error">{copy.overspent}</span>}
            {priceError && <span className="ww-pay__error">{priceError}</span>}
            {requoted && <Warning tone="warning" title={requoted} />}
            {intoRow && <p className="ww-sheet__note">{copy.earnedRestarts}</p>}
            {termsRow?.words && (
              <SavingsTermsAccept
                words={termsRow.words}
                remembered={remembered}
                updated={standing === "updated" ? termsRow.words.version : undefined}
                accepted={accepted}
                onChange={(on) => setAcceptedFor(on ? termsRow.id : undefined)}
              />
            )}
          </div>
          <div className={styles.actions}>
            <SponsoredActionNotice reason={unsponsored} />
            <PrimaryGradientButton
              title={busy ? busyLabel : copy.confirm}
              isDisabled={!valid || busy || !!unsponsored || termsNeeded}
              onClick={run}
              style={{ width: "100%" }}
            />
          </div>
        </>
      )}

      {phase === "working" && (
        <OperationHandOff onLeave={leave} title={copy.working[intoFigures ? "route" : direction]} />
      )}
    </Modal>
  )
}
