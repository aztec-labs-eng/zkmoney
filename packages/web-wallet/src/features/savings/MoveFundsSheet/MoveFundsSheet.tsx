import { useState } from "react"
import type { Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  moveFlowInitial,
  openMoveFlow,
  selectMoveLine,
  selectMoveQuote,
  UNREAD,
  useStore,
  type MoveFlowInputs,
  type MoveQuoteError,
  type SavingsDirection,
} from "@obsidion/front-core"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { AmountStep } from "../../../ui/flow/AmountStep/AmountStep"
import { PickerList, type PickerItem } from "../../../ui/PickerList/PickerList"
import type { TransferAsset } from "../../../ui/TransferWidget/TransferWidget"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  usdAtomic,
  usdAtomicFloor,
  usdFigure,
} from "../../../ui/format"
import { useProvingOutcome } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { Warning } from "../../../ui/Warning"
import { DepositFact } from "../../../ui/screens/DepositFact"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { SavingsTermsAccept } from "../SavingsTerms/SavingsTerms"
import { useBusyLabel, useUserFlowActive } from "../../operations/operations"
import { OperationHandOff } from "../../operations/OperationHandOff"
import { FEE_UNAVAILABLE_COPY, ProtocolFeeNote } from "../../withdraw/withdrawQuote"
import { mainTransferAsset } from "../../withdraw/withdrawAssets"
import { LimitNotice, usdFigureGrouped } from "../../limits/publicLimit"
import { apyPercent } from "@obsidion/front-core"
import { holdingRow, type HoldingRowView } from "@obsidion/front-core"
import type { HoldingWords } from "../../../config/env"
import { MoveVault, vaultPickerItem, vaultTransferAsset } from "../MoveVault/MoveVault"
import { moveNowEta, savingsEtaCopy, useSavingsMoveTiming } from "../savingsMoveTiming"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { useSession } from "../../../session/session"
import { moveFlowDeps, moveRules } from "./moveFlowDeps"
import styles from "./MoveFundsSheet.module.css"
import copy from "./MoveFundsSheet.copy"
import { fmt } from "../../../lib/fmt"

/** A payback time in the unit that fits: days under two months, months under two years, else years. */
function paybackLabel(years: number): string {
  const unit = (count: number, word: "day" | "month" | "year") =>
    fmt(copy.payback[count === 1 ? word : (`${word}s` as const)], { count })
  if (years * 12 < 2) return unit(Math.max(1, Math.round(years * 365)), "day")
  if (years < 2) return unit(Math.round(years * 12), "month")
  return unit(Math.round(years), "year")
}

/** What the confirm step says a move takes while the live timing has not loaded. */
const FALLBACK_ESTIMATE = copy.fallbackEstimate

/** The "Move to" picker's id for Main Account; a holding id never takes it. */
const MAIN = "main"

/** A vault by the profile's name for it, else its asset's. */
const vaultName = (vault: HoldingRowView<HoldingWords> | undefined) =>
  vault?.words?.rateName ??
  (vault?.symbol === undefined ? copy.savings : fmt(copy.vaultName, { symbol: vault.symbol }))

/** Why a quote could not price the move. */
const quoteErrorCopy = ({ fee }: MoveQuoteError) =>
  fee === undefined ? FEE_UNAVAILABLE_COPY : fmt(copy.feeNotCovered, { fee: usdAtomic(fee) })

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
  onClose,
}: {
  direction: SavingsDirection
  initialAmount?: string
  /** The vault the move goes through, picked from its details. */
  holdingId?: string
  onClose: () => void
}) {
  const txAmountCap = useTxAmountCap()
  const session = useSession()
  const savings = useStore(session.savingsLine)
  const vaultSwapTargets = useStore(session.vaultSwapTargets)
  const wallet = useStore(session.balances.view)
  const outcome = useProvingOutcome("savings")
  const timing = useSavingsMoveTiming()
  // Filled in below, once this render has read the flow's state.
  let inputs: MoveFlowInputs<HoldingWords> | undefined
  const flow = useScreenFlow(
    () => inputs!,
    (latest) => {
      const initial = moveFlowInitial({
        direction: initialDirection,
        amount: initialAmount,
        holdingId,
      })
      return openMoveFlow(moveFlowDeps(session, initial), () => latest()())
    },
  )
  const s = useStore(flow.state)
  const phase = s.step
  const { picked } = selectMoveLine(s, savings)
  const savingsCap = useStore(
    picked ? session.page.chain.txAmountCap(picked.line.held.portal as Address) : UNREAD,
    (state) => (state.status === "ready" ? state.value : undefined),
  )
  const { holdingCopy } = session.page.config
  const v = selectMoveQuote(s, {
    savings,
    words: holdingCopy,
    vaultSwapTargets,
    wallet,
    txAmountCap,
    savingsCap,
    eta: timing && moveNowEta(timing, Date.now()),
    rules: moveRules,
  })
  inputs = { view: v, vaultSwapTargets, outcome, onClose }
  useStore(flow.quote(v.ask))
  const {
    direction,
    row,
    choices,
    destinations,
    intoRow,
    termsRow,
    available,
    availableKnown,
    maxAmount,
    burnAtomic,
    feeOnTop,
    overspent,
    feeOverspent,
    limitNotice,
    current,
    quoted,
    quoting,
    rate,
    intoRate,
    payback,
    slowPayback,
    gain,
    valid,
    accepted,
    termsNeeded,
  } = v
  const amount = v.text
  const parsed = parseAmount(amount)
  /** Which asset chip's choices are open. The From and To labels stay labels. */
  const [menu, setMenu] = useState<"from" | "to">()
  // The burn sequence seeds the burn's record just before the burn: past it a cancel is too late.
  const seeded = useStore(session.withdrawals.list, ({ records }) =>
    records.some((r) => r.operationId === s.running?.operationId),
  )
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const unsponsored = useSponsoredActionBlock(phase === "confirm")

  const from = direction === "in" ? copy.main : copy.savings
  const intoSymbol = intoRow?.symbol
  const to =
    direction === "in" || (intoRow && intoSymbol === undefined)
      ? copy.savings
      : intoSymbol !== undefined
      ? fmt(copy.vaultName, { symbol: intoSymbol })
      : copy.main

  const entry = amountError(amount) || (current?.error && quoteErrorCopy(current.error))
  const problem: { text: string; testId?: string } | undefined =
    v.problem === "noTerms"
      ? { text: copy.noTerms, testId: "move-no-terms" }
      : v.problem === "overVault"
      ? { text: copy.overVault, testId: "move-other-vault" }
      : v.problem === "overspent"
      ? { text: copy.overspent }
      : v.problem === "feeOverspent"
      ? { text: fmt(copy.feeOverspent, { amount: usdAtomic(quoted!.amount) }) }
      : v.problem === "entry" && entry
      ? { text: entry }
      : undefined

  // A swap names both rates: what it gains, or that the vault it lands in earns less.
  const rateNote =
    !quoted || rate === undefined || intoRate === undefined
      ? undefined
      : !gain
      ? fmt(copy.switchNote.lower, { from: apyPercent(rate), to: apyPercent(intoRate) })
      : Number.isFinite(gain.paybackYears)
      ? fmt(copy.switchNote.higher, {
          from: apyPercent(rate),
          to: apyPercent(intoRate),
          amount: usdAtomicFloor(quoted.net),
          gain: usdAtomic(gain.yearly),
          fee: usdAtomic(quoted.fee),
          time: paybackLabel(gain.paybackYears),
        })
      : undefined
  const paybackLine =
    payback !== undefined && Number.isFinite(payback) && rate !== undefined && quoted?.fee
      ? fmt(slowPayback ? copy.payback.slow : copy.payback.line, {
          apy: apyPercent(rate),
          amount: usdAtomic(quoted.net),
          time: paybackLabel(payback),
          fee: usdAtomic(quoted.fee),
        })
      : undefined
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
  const typedUsd = usdFigure(String(Number.isFinite(parsed) ? parsed : 0))
  const figure = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomicFloor(value)
  const exact = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomic(value)

  // Both amount steps show these alike.
  const limitLine = limitNotice && (
    <LimitNotice
      operation="move"
      problem={limitNotice}
      maximum={maxAmount && usdFigureGrouped(maxAmount)}
      onUseMaximum={maxAmount ? flow.max : undefined}
    />
  )
  const protocolFee = (
    <ProtocolFeeNote
      fee={quoting ? undefined : quoted?.quote.withdrawalFee}
      beneficiary={quoted?.quote.feeBeneficiary}
    />
  )

  const dismiss =
    phase === "working" ? undefined : phase === "vault" ? () => flow.go("amount") : flow.close
  // Out of a vault that can swap, the move picks where it lands.
  const routed = destinations.length > 0
  // The swap's amount step brings its own head.
  const widget = phase === "amount" && routed
  const title =
    phase === "vault" ? copy.title.vault : routed ? copy.title.route : copy.title[direction]
  const pickSource = (id: string) => {
    flow.pickSource(id)
    setMenu(undefined)
  }
  const pickDestination = (id: string) => {
    flow.pickDestination(id === MAIN ? undefined : id)
    setMenu(undefined)
  }
  const assetChoice = (
    asset: TransferAsset,
    side: "from" | "to",
    items: readonly PickerItem[],
    selected: string | undefined,
    onPick: (id: string) => void,
  ): TransferAsset => ({
    ...asset,
    testId: `move-change-${side}`,
    onPick: () => setMenu((open) => (open === side ? undefined : side)),
    onDismiss: () => setMenu(undefined),
    menu:
      menu === side ? <PickerList selected={selected} onPick={onPick} items={items} /> : undefined,
  })
  const toItems: PickerItem[] = [
    {
      id: MAIN,
      icon: (
        <span className={styles.main} aria-hidden>
          {copy.mainInitial}
        </span>
      ),
      title: copy.main,
    },
    ...destinations.map((figures) => vaultPickerItem(holdingRow(figures, holdingCopy))),
  ]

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
          {!widget && (
            <GradientText size={24} weight={700}>
              {title}
            </GradientText>
          )}
        </>
      )}

      {widget && row && (
        <AmountStep
          title={title}
          send={{
            who: vaultName(row),
            testId: "move-from",
            ariaLabel: fmt(copy.amountFrom, { account: from }),
            value: amount,
            onChange: flow.typed,
            note: `${copy.available} ${availableKnown ? usdAtomicFloor(available) : "—"}`,
            max: { onClick: flow.max, disabled: !maxAmount },
            asset:
              choices.length > 1
                ? assetChoice(
                    vaultTransferAsset(row),
                    "from",
                    choices.map(vaultPickerItem),
                    row.id,
                    pickSource,
                  )
                : vaultTransferAsset(row),
          }}
          receive={{
            who: intoRow ? vaultName(intoRow) : copy.main,
            testId: "move-to",
            approx: true,
            value: quoted ? floorToCents(quoted.net, DEFAULT_DECIMALS) : "",
            fee:
              burnAtomic === undefined || current?.error !== undefined
                ? "none"
                : quoted
                ? { figure: usdAtomic(quoted.fee) }
                : "unknown",
            asset: assetChoice(
              intoRow ? vaultTransferAsset(intoRow) : mainTransferAsset(),
              "to",
              toItems,
              s.into ?? MAIN,
              pickDestination,
            ),
          }}
          errors={problem ? [problem] : []}
          notices={
            <>
              {limitLine}
              {protocolFee}
              {rateNote && <Warning tone={gain ? "info" : "warning"} title={rateNote} />}
            </>
          }
          button={{
            title: copy.review,
            disabled: !valid,
            onClick: () => {
              setMenu(undefined)
              flow.go("confirm")
            },
          }}
        />
      )}

      {phase === "amount" && !routed && (
        <>
          <div className="ww-fund__fields">
            <MoveVault row={row} choices={choices} onChange={() => flow.go("vault")} />
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{fmt(copy.amountFrom, { account: from })}</span>
              <span>
                {copy.available} <b>{availableKnown ? usdAtomicFloor(available) : "—"}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label={fmt(copy.amountFrom, { account: from })}
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder="$0.00"
                  value={amount}
                  onChange={(e) => flow.typed(decimalInput(e.target.value))}
                />
                <small>
                  {row?.symbol === undefined
                    ? typedUsd
                    : fmt(copy.assetUsd, { symbol: row.symbol, usd: typedUsd })}
                </small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!maxAmount}
                  onClick={flow.max}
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
            <div className="ww-sheet__facts">
              <DepositFact label={copy.l1Fee}>
                <b>{figure(quoted?.fee)}</b>
              </DepositFact>
              {protocolFee}
              <hr className="ww-divider" />
              {feeOnTop ? (
                <DepositFact label={fmt(copy.pays, { account: from })}>
                  <b>{figure(quoted?.value)}</b>
                </DepositFact>
              ) : (
                <DepositFact label={fmt(copy.receives, { account: to })}>
                  <b>≈ {figure(quoted?.net)}</b>
                </DepositFact>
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
            {rateNote && <Warning tone={gain ? "info" : "warning"} title={rateNote} />}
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
            onClick={() => flow.go("confirm")}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "vault" && <MoveVault row={row} choices={choices} onPick={pickSource} />}

      {phase === "confirm" && (
        <>
          <div className="ww-fund__fields">
            <div className="ww-sheet__facts">
              <DepositFact label={copy.from}>
                {direction === "in" ? <b>{from}</b> : savingsFact}
              </DepositFact>
              <DepositFact label={copy.to}>
                {direction === "in" || intoRow ? vaultFact(intoRow ?? row) : <b>{to}</b>}
              </DepositFact>
              <DepositFact label={copy.amount}>
                <b>{exact(feeOnTop ? quoted?.net : quoted?.value)}</b>
              </DepositFact>
              <DepositFact label={copy.l1Fee}>
                <b>{exact(quoted?.fee)}</b>
              </DepositFact>
              {protocolFee}
              <hr className="ww-divider" />
              {feeOnTop ? (
                <DepositFact label={fmt(copy.pays, { account: from })}>
                  <b>{exact(quoted?.value)}</b>
                </DepositFact>
              ) : (
                <DepositFact label={fmt(copy.receives, { account: to })}>
                  <b>≈ {figure(quoted?.net)}</b>
                </DepositFact>
              )}
              <DepositFact label={copy.estimatedTime}>
                <b>{v.eta ? savingsEtaCopy(v.eta) : FALLBACK_ESTIMATE}</b>
              </DepositFact>
            </div>
            {(overspent || feeOverspent) && <span className="ww-pay__error">{copy.overspent}</span>}
            {current?.error && (
              <span className="ww-pay__error">{quoteErrorCopy(current.error)}</span>
            )}
            {s.requoted && (
              <Warning
                tone="warning"
                title={fmt(copy.quoteChanged, { fee: usdAtomic(s.requoted.fee) })}
              />
            )}
            <p className="ww-sheet__note">{copy.keepOpen}</p>
            {intoRow && <p className="ww-sheet__note">{copy.earnedRestarts}</p>}
            {termsRow?.words && (
              <SavingsTermsAccept
                words={termsRow.words}
                accepted={accepted}
                onChange={flow.accept}
              />
            )}
          </div>
          <div className={styles.actions}>
            <SponsoredActionNotice reason={unsponsored} />
            <PrimaryGradientButton
              title={busy ? busyLabel : copy.confirm}
              isDisabled={!valid || busy || !!unsponsored || termsNeeded}
              onClick={flow.submit}
              style={{ width: "100%" }}
            />
          </div>
        </>
      )}

      {phase === "working" && (
        <OperationHandOff
          onLeave={flow.close}
          onCancel={s.running && !seeded ? flow.cancel : undefined}
        />
      )}
    </Modal>
  )
}
