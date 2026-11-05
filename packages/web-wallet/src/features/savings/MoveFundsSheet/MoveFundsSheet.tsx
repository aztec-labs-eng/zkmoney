import { useEffect, useRef, useState } from "react"
import { getAddress, isAddress, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  SavingsFeeError,
  savingsMoveEta,
  savingsPaybackYears,
  useStore,
  WalletError,
} from "@obsidion/front-core"
import type {
  SavingsDirection,
  SavingsMoveStage,
  SavingsMoveTiming,
  SavingsPosition,
} from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { failureCode, fireEvent } from "../../../lib/analytics"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  shortL1Addr,
  usdAtomic,
  usdAtomicFloor,
  usdFigure,
} from "../../../ui/format"
import { useProvingOutcome } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { Warning } from "../../../ui/Warning"
import { DepositFact } from "../../../ui/screens/DepositFact"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { SavingsTermsAccept } from "../SavingsTerms/SavingsTerms"
import { useBusyLabel } from "../../operations/operations"
import { OperationHandOff } from "../../operations/OperationHandOff"
import { useUserFlowActive } from "../../provingGate"
import { FEE_UNAVAILABLE_COPY, ProtocolFeeNote } from "../../withdraw/withdrawQuote"
import { LimitNotice, usdFigureGrouped } from "../../limits/publicLimit"
import {
  sharesBurnLimitProblem,
  sharesBurnMax,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../limits/withdrawalLimit"
import { apyPercent } from "../EarningsCalculator"
import { SavingsQuoteChangedError } from "../quoteChanged"
import { savingsEtaCopy, useSavingsMoveTiming } from "../savingsMoveTiming"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { useSavingsMover } from "../savingsMover"
import type { MoveQuote, MoverKind } from "../savingsMover"
import { useSession } from "../../../session/session"
import styles from "./MoveFundsSheet.module.css"
import copy from "./MoveFundsSheet.copy"
import { fmt } from "../../../lib/fmt"

const QUOTE_DEBOUNCE_MS = 400

/** A payback time in the unit that fits: days under two months, months under two years, else years. */
function paybackLabel(years: number): string {
  const unit = (count: number, word: "day" | "month" | "year") =>
    fmt(copy.payback[count === 1 ? word : (`${word}s` as const)], { count })
  if (years * 12 < 2) return unit(Math.max(1, Math.round(years * 365)), "day")
  if (years < 2) return unit(Math.round(years * 12), "month")
  return unit(Math.round(years), "year")
}

/** The sheet says how long a move in takes to earn back its fee, and warns past a year. */
const PAYBACK_WARNING_YEARS = 1

/** What the confirm step says a move takes while the live timing has not loaded. */
const FALLBACK_ESTIMATE = copy.fallbackEstimate

/** The whole journey for a move confirmed now: the estimator's submitting phase, from this moment. */
function moveEstimate(timing: SavingsMoveTiming | undefined, nowMs: number): string {
  if (!timing) return FALLBACK_ESTIMATE
  const burn = { phase: "submitting" as const, startTime: nowMs }
  const eta = savingsMoveEta({ startTime: nowMs }, burn, timing, nowMs)
  return eta ? savingsEtaCopy(eta) : FALLBACK_ESTIMATE
}

/** The shares worth `value` dollars at the position's price; every share for the whole value. */
export function sharesFor(
  position: Pick<SavingsPosition, "shares" | "value">,
  value: bigint,
): bigint {
  if (position.value === 0n || value >= position.value) return position.shares
  return (value * position.shares) / position.value
}

/**
 * Amount entry, review and the sponsored burn of a move between Main and Savings. The typed
 * figure is what leaves the source; the fee comes out of it and the rest lands. The passkey
 * ceremony is the last beat needing the user: `OperationHandOff` then closes the sheet while the
 * proof and the send carry on under the bell. Cancel is honored only while the burn is still building.
 * With more than one position to pick, a selector picks it.
 */
export function MoveFundsSheet({
  direction: initialDirection,
  initialAmount = "",
  kind = "vault",
  onClose,
}: {
  direction: SavingsDirection
  initialAmount?: string
  /** Savings moves vault positions; Invest, token positions. */
  kind?: MoverKind
  onClose: () => void
}) {
  const txAmountCap = useTxAmountCap()
  const [direction, setDirection] = useState(initialDirection)
  const [picked, setPicked] = useState<string>()
  const mover = useSavingsMover(direction, picked, kind)
  const [toL1, setToL1] = useState(false)
  const [l1Address, setL1Address] = useState("")
  const l1 = direction === "out" && mover.native && toL1
  const recipient = l1 && isAddress(l1Address) ? getAddress(l1Address) : undefined
  const { position, quote, quoteOnTop, move, targets, selected, quoteToL1, moveToL1 } = mover
  const savingsCap = useTxAmountCap(mover.deployment)
  const wallet = useStore(useSession().balances.view)
  const [amount, setAmount] = useState(initialAmount)
  const [maxed, setMaxed] = useState(false)
  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<SavingsMoveStage>("building")
  const [priced, setPriced] = useState<{
    key: string
    quote?: MoveQuote
    error?: string
  } | null>(null)
  const [quoting, setQuoting] = useState(false)
  /** Why the review shows figures other than the ones confirmed. */
  const [requoted, setRequoted] = useState<string>()
  // A move in needs the terms accepted here, each time; a move out is the user's own funds coming back.
  const [accepted, setAccepted] = useState(false)
  const termsNeeded = direction === "in" && !accepted
  const cancelled = useRef(false)
  const left = useRef(false)
  const outcome = useProvingOutcome("savings")
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const unsponsored = useSponsoredActionBlock(phase === "confirm")
  const timing = useSavingsMoveTiming()

  const account = kind === "token" ? copy.invest : copy.savings
  const from = direction === "in" ? copy.main : account
  const to = direction === "in" ? account : l1 ? copy.l1Address : copy.main
  const titles = kind === "token" ? copy.titleInvest : copy.title
  const available = direction === "in" ? wallet.main?.atomic ?? 0n : position?.value ?? 0n
  const availableKnown = direction === "in" ? wallet.live : position !== null
  const parsed = parseAmount(amount)
  const valueAtomic =
    !amountError(amount) && parsed > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : undefined
  const maxShares = position ? sharesBurnMax(position.shares, savingsCap) : undefined
  // MAX moving in stops at Main's withdrawal limit; moving out, at the per-burn share maximum.
  const maxValue =
    direction === "in"
      ? withdrawalMaxAtomic(available, txAmountCap) ?? 0n
      : position && maxShares !== undefined && position.shares > 0n
      ? (position.value * maxShares) / position.shares
      : available
  // MAX shows the balance to the cent, rounded down; while it stands, the move takes the whole
  // balance, so a move out leaves no share behind and a move in none of the DAI past the cent.
  const maxAmount =
    availableKnown && maxValue > 0n ? floorToCents(maxValue, DEFAULT_DECIMALS) : undefined
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)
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
      : position
      ? sharesFor(position, valueAtomic)
      : undefined
  // A move in pays its fee on top, so Savings receives what was typed; MAX has nothing on top.
  const feeOnTop = direction === "in" && !maxed
  const overspent = availableKnown && valueAtomic !== undefined && valueAtomic > available
  // The limit a withdrawal of this burn meets: Main's on the DAI moving in, the per-burn maximum on
  // the shares moving out.
  const limitProblem =
    burnAtomic === undefined
      ? undefined
      : direction === "in"
      ? withdrawalLimitProblem(burnAtomic, txAmountCap)
      : sharesBurnLimitProblem(burnAtomic, savingsCap)
  const key =
    burnAtomic === undefined
      ? ""
      : `${selected ?? ""}:${direction}:${burnAtomic}:${feeOnTop ? "top" : "off"}:${
          l1 ? recipient ?? "" : "main"
        }`

  useEffect(() => {
    if (!key || burnAtomic === undefined || burnAtomic <= 0n || overspent || (l1 && !recipient)) {
      setPriced(null)
      setQuoting(false)
      return
    }
    let stale = false
    setQuoting(true)
    const priceMove = async () => {
      if (recipient) return quoteToL1(burnAtomic, recipient)
      if (!feeOnTop) return quote(direction, burnAtomic)
      if (quoteOnTop) return quoteOnTop(burnAtomic)
      // Burn the shortfall on top until the net lands at the typed figure; fees can move between quotes.
      let gross = burnAtomic
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const result = await quote("in", gross)
          if (result.net >= burnAtomic) return result
          gross += burnAtomic - result.net
        } catch (err) {
          if (!(err instanceof SavingsFeeError)) throw err
          gross = burnAtomic + err.fee
        }
      }
      throw new WalletError("savings.feeUnsettled")
    }
    const timer = setTimeout(() => {
      priceMove()
        .then(
          (result) => {
            if (!stale) setPriced({ key, quote: result })
          },
          (err: unknown) => {
            if (stale) return
            if (!(err instanceof SavingsFeeError)) console.warn("[savings] quote failed:", err)
            setPriced({
              key,
              error:
                err instanceof SavingsFeeError
                  ? fmt(copy.feeNotCovered, { fee: usdAtomic(err.fee) })
                  : FEE_UNAVAILABLE_COPY,
            })
          },
        )
        .finally(() => !stale && setQuoting(false))
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [key, direction, burnAtomic, overspent, feeOnTop, quote, quoteOnTop, l1, recipient, quoteToL1])

  const current = priced?.key === key ? priced : null
  const quoted = current?.quote
  // Once priced, what Main burns is the quote's amount: the typed figure plus the fee on a move in.
  const feeOverspent =
    feeOnTop && availableKnown && quoted !== undefined && quoted.amount > available
  const grossLimitProblem =
    feeOnTop && quoted !== undefined
      ? withdrawalLimitProblem(quoted.amount, txAmountCap)
      : undefined
  const payback =
    direction === "in" && quoted && position?.apy !== undefined
      ? savingsPaybackYears(quoted.net, quoted.fee, position.apy)
      : undefined
  const paybackLine =
    payback !== undefined &&
    Number.isFinite(payback) &&
    position?.apy !== undefined &&
    quoted &&
    quoted.fee > 0n
      ? fmt(copy.payback.line, {
          apy: apyPercent(position.apy),
          time: paybackLabel(payback),
          fee: usdAtomic(quoted.fee),
        })
      : undefined
  const slowPayback = payback !== undefined && payback > PAYBACK_WARNING_YEARS
  const valid =
    burnAtomic !== undefined &&
    burnAtomic > 0n &&
    !overspent &&
    !feeOverspent &&
    !limitProblem &&
    !grossLimitProblem &&
    (!l1 || recipient !== undefined) &&
    quoted !== undefined &&
    !quoting
  const figure = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomicFloor(value)
  const exact = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomic(value)

  const run = async () => {
    if (!valid || quoted === undefined) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    setStage("building")
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    try {
      const onStage = (next: SavingsMoveStage) => {
        // Only here: past the proof the burn is away, and a cancel would erase a real move.
        if (next === "proving" && cancelled.current) throw cancellation
        outcome.updateStage(next)
        setStage(next)
      }
      await (recipient
        ? moveToL1(quoted.amount, recipient, onStage)
        : move(direction, quoted.amount, onStage))
      outcome.finish()
      if (!left.current) onClose()
    } catch (e) {
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      if (e instanceof SavingsQuoteChangedError) {
        if (left.current) return
        setPriced({ key, quote: e.quote })
        setRequoted(e.message)
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", { action: "savings:move", code: failureCode(e) })
      if (left.current) return
      showReportableError(e, "savings:move")
      setPhase("confirm")
    }
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }
  const dismiss = phase === "working" ? undefined : onClose

  return (
    <Modal
      variant="bare"
      label={copy.label}
      className={phase === "confirm" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <>
          <div className="ww-deposit-warning__close">
            <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={dismiss} />
          </div>
          {phase === "confirm" && (
            <span className="ww-deposit__connect-icon">
              <Icon name="earn" size={24} color="#fff" />
            </span>
          )}
          <GradientText size={24} weight={700}>
            {direction === "in" ? titles.in : titles.out}
          </GradientText>
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <div className={styles.moveRoute}>
              <span>
                <small>{copy.from}</small>
                <b>{from}</b>
              </span>
              <button
                type="button"
                className={`zkm-btn-reset ${styles.moveSwap}`}
                aria-label={copy.swap}
                onClick={() => {
                  setDirection(direction === "in" ? "out" : "in")
                  setMaxed(false)
                }}
              >
                <Icon name="payments-arrows-horizontal" size={16} />
              </button>
              <span>
                <small>{copy.to}</small>
                <b>{to}</b>
              </span>
            </div>
            {targets.length > 1 && (
              <label className="zkm-field">
                <span className="zkm-field__label">
                  {kind === "token" ? copy.investPosition : copy.position}
                </span>
                <span className={`zkm-field__box ${styles.select}`}>
                  <select
                    value={selected}
                    onChange={(e) => {
                      setMaxed(false)
                      setPicked(e.target.value)
                    }}
                  >
                    {targets.map((t) => (
                      <option key={t.featureId} value={t.featureId}>
                        {t.name ?? copy.otherPosition}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron-down" size={16} color="var(--text-primary)" />
                </span>
              </label>
            )}
            {direction === "out" && mover.native && (
              <label className="zkm-field">
                <span className="zkm-field__label">{copy.destination}</span>
                <span className={`zkm-field__box ${styles.select}`}>
                  <select
                    value={toL1 ? "l1" : "main"}
                    onChange={(e) => setToL1(e.target.value === "l1")}
                  >
                    <option value="main">{copy.main}</option>
                    <option value="l1">{copy.l1Destination}</option>
                  </select>
                  <Icon name="chevron-down" size={16} color="var(--text-primary)" />
                </span>
              </label>
            )}
            {l1 && (
              <label className="zkm-field">
                <span className="zkm-field__label">{copy.l1Address}</span>
                <span className="zkm-field__box">
                  <input
                    aria-label={copy.l1Address}
                    placeholder={copy.l1AddressPlaceholder}
                    spellCheck={false}
                    value={l1Address}
                    onChange={(e) => setL1Address(e.target.value.trim())}
                  />
                </span>
              </label>
            )}
            {l1 && l1Address !== "" && !recipient && (
              <span className="ww-pay__error">{copy.l1AddressInvalid}</span>
            )}
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{copy.amountToMove}</span>
              <span>
                {copy.available} <b>{availableKnown ? usdAtomicFloor(available) : "—"}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label={copy.amountToMove}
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
                <small>{usdFigure(String(Number.isFinite(parsed) ? parsed : 0))}</small>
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
            {overspent ? (
              <span className="ww-pay__error">{copy.overspent}</span>
            ) : feeOverspent ? (
              <span className="ww-pay__error">
                {fmt(copy.feeOverspent, { amount: usdAtomic(quoted!.amount) })}
              </span>
            ) : limitProblem ?? grossLimitProblem ? (
              <LimitNotice
                operation="withdrawal"
                problem={(limitProblem ?? grossLimitProblem)!}
                maximum={maxAmount && usdFigureGrouped(maxAmount)}
                onUseMaximum={maxAmount ? () => setMaxed(true) : undefined}
              />
            ) : amountError(amount) ? (
              <span className="ww-pay__error">{amountError(amount)}</span>
            ) : (
              current?.error && <span className="ww-pay__error">{current.error}</span>
            )}
            <div className="ww-deposit__input ww-sheet__fact">
              <span>{copy.l1Fee}</span>
              <b style={{ fontSize: 14 }}>{figure(quoted?.fee)}</b>
            </div>
            <ProtocolFeeNote
              fee={quoting ? undefined : quoted?.withdrawalFee}
              beneficiary={quoted?.feeBeneficiary}
            />
            <div className="ww-deposit__input ww-sheet__fact">
              {feeOnTop ? (
                <>
                  <span>{fmt(copy.pays, { account: from })}</span>
                  <b style={{ fontSize: 14 }}>{figure(quoted?.value)}</b>
                </>
              ) : (
                <>
                  <span>{fmt(copy.receives, { account: to })}</span>
                  <b style={{ fontSize: 14 }}>≈ {figure(quoted?.net)}</b>
                </>
              )}
            </div>
            {quoting && (
              <p
                className="ww-sheet__note"
                role="status"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <Spinner size={12} color="currentColor" /> {copy.gettingFee}
              </p>
            )}
            {direction === "in" && kind === "vault" && (
              <p className="ww-sheet__note">
                {position?.apy !== undefined
                  ? fmt(copy.apy, { apy: apyPercent(position.apy) })
                  : copy.rateUnavailable}
              </p>
            )}
            {paybackLine &&
              (slowPayback ? (
                <Warning tone="warning" title={paybackLine} />
              ) : (
                <p className="ww-sheet__note">{paybackLine}</p>
              ))}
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
            <div className="ww-sheet__facts">
              <DepositFact label={copy.from}>
                <b>{from}</b>
              </DepositFact>
              <DepositFact label={copy.to}>
                <b>{recipient ? shortL1Addr(recipient) : to}</b>
              </DepositFact>
              {targets.length > 1 && (
                <DepositFact label={kind === "token" ? copy.investPosition : copy.position}>
                  <b>{targets.find((t) => t.featureId === selected)?.name ?? copy.otherPosition}</b>
                </DepositFact>
              )}
              <DepositFact label={copy.amount}>
                <b>{exact(feeOnTop ? quoted?.net : quoted?.value)}</b>
              </DepositFact>
              <DepositFact label={copy.l1Fee}>
                <b>{exact(quoted?.fee)}</b>
              </DepositFact>
              <ProtocolFeeNote
                fee={quoting ? undefined : quoted?.withdrawalFee}
                beneficiary={quoted?.feeBeneficiary}
              />
              <hr className="ww-divider" />
              {feeOnTop ? (
                <DepositFact label={fmt(copy.pays, { account: from })}>
                  <b>{exact(quoted?.value)}</b>
                </DepositFact>
              ) : (
                <DepositFact label={fmt(copy.receives, { account: to })}>
                  <b>≈ {exact(quoted?.net)}</b>
                </DepositFact>
              )}
              <DepositFact label={copy.estimatedTime}>
                <b>{moveEstimate(timing, Date.now())}</b>
              </DepositFact>
            </div>
            {(overspent || feeOverspent) && <span className="ww-pay__error">{copy.overspent}</span>}
            {current?.error && <span className="ww-pay__error">{current.error}</span>}
            {requoted && <Warning tone="warning" title={requoted} />}
            <p className="ww-sheet__note">{copy.keepOpen}</p>
            {direction === "in" && (
              <SavingsTermsAccept
                accepted={accepted}
                onChange={setAccepted}
                {...(mover.riskText ? { riskText: mover.riskText } : {})}
              />
            )}
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : copy.confirm}
            isDisabled={!valid || busy || !!unsponsored || termsNeeded}
            onClick={run}
            style={{ width: "100%" }}
          />
        </>
      )}

      {phase === "working" && (
        <OperationHandOff
          onLeave={leave}
          onCancel={
            stage === "building"
              ? () => {
                  cancelled.current = true
                }
              : undefined
          }
        />
      )}
    </Modal>
  )
}
