import { useMemo, useRef, useState } from "react"
import { parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  bestEffort,
  holdingUsd,
  savingsVaultSwapGain,
  UNREAD,
  type SavingsDirection,
  type SavingsMoveTiming,
  WalletError,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { AmountStep } from "../../parts/flow/AmountStep/AmountStep"
import type { PickerItem } from "../../parts/PickerList/PickerList"
import type { TransferAsset } from "../../parts/TransferWidget/TransferWidget"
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
import { Warning } from "../../parts/Warning"
import { DepositFact } from "../../parts/DepositFact"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { SavingsTermsAccept } from "../SavingsTerms/SavingsTerms"
import { failureCodeOf } from "@obsidion/wallet-features/operations/operations"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import { ProtocolFeeNote } from "../../withdraw/withdrawQuote"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import { mainTransferAsset } from "../../withdraw/withdrawAssetIcons/withdrawAssetIcons"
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
import { MoveVault, vaultPickerItem, vaultTransferAsset } from "../MoveVault/MoveVault"
import { moveNowEta } from "@obsidion/front-core"
import { savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
import { useSavingsMoveTiming } from "@obsidion/wallet-features/flows/savings/useSavingsMoveTiming"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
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
  const analytics = useAnalytics()
  const session = useSession()
  const txAmountCap = useTxAmountCap(session)
  const savings = useStore(session.savingsLine)
  const direction = savingsMoveDirection(savings, initialDirection)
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
  const through = moveLines(savings, direction)
  const choices = through.map((figures) => holdingRow(figures, holdingCopy))
  const position = picked?.position ?? null
  // The vaults a move out of the line can swap into, as the engine offers them.
  const targets = useStore(session.vaultSwapTargets, (all) =>
    direction === "out" && line ? all.get(line.id) ?? NO_TARGETS : NO_TARGETS,
  )
  const destinations = savings.lines.filter((figures) => targets.includes(figures.line.id))
  const [into, setInto] = useState<string>()
  const intoFigures = destinations.find((figures) => figures.line.id === into)
  const intoRow = intoFigures && holdingRow(intoFigures, holdingCopy)
  // The vault whose terms the move accepts: the one a move in or a switch puts funds into.
  const termsRow = direction === "in" ? row : intoRow
  const assetDecimals = intoFigures
    ? intoFigures.price?.assetDecimals
    : position?.assetDecimals ?? picked?.price?.assetDecimals
  const savingsCap = useStore(
    line ? session.page.chain.txAmountCap(line.held.portal as Address) : UNREAD,
    (state) => (state.status === "ready" ? state.value : undefined),
  )
  const wallet = useStore(session.balances.view)
  const [maxed, setMaxed] = useState(false)
  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  /** Which asset chip's choices are open. The From and To labels stay labels. */
  const [menu, setMenu] = useState<"from" | "to">()
  /** The move the rail refused at a changed quote, and its burn to price again as it stands. */
  const [requote, setRequote] = useState<{ request: MovePriceRequest; again: MovePriceRequest }>()
  /** Why the review shows figures other than the ones confirmed. */
  const [requoted, setRequoted] = useState<string>()
  // Funds going into a vault need its terms accepted here, each time; a move out is the user's own
  // funds coming back. Kept by that vault: one provider's terms never stand for another's.
  const [acceptedFor, setAcceptedFor] = useState<string>()
  const accepted = termsRow !== undefined && acceptedFor === termsRow.id
  const termsNeeded = (direction === "in" || intoRow !== undefined) && !accepted
  const left = useRef(false)
  /** The move this sheet runs: its operation, and the cancel its build honors. */
  const [running, setRunning] = useState<{ operationId: string; cancel: AbortController }>()
  // The burn sequence seeds the burn's record just before the burn: past it a cancel is too late.
  const seeded = useStore(session.withdrawals.list, ({ records }) =>
    records.some((r) => r.operationId === running?.operationId),
  )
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
    main: wallet.readThisSession ? wallet.main?.atomic ?? 0n : undefined,
    mainCap: txAmountCap,
    sharesCap: savingsCap,
    terms: termsRow,
    amount: valueAtomic,
    maxed,
  }
  const { available, max, burn: burnAtomic, feeOnTop, priceable } = savingsMoveDraft(moveInput)
  // MAX shows the balance to the cent, rounded down; while it stands, the move takes the whole
  // balance, so a move out leaves no share behind and a move in none of the DAI past the cent.
  const maxAmount = max === undefined ? undefined : floorToCents(max, DEFAULT_DECIMALS)
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)
  // The lines are in the request: a quote of one route never prices another.
  const lineId = line?.id
  const intoId = intoFigures?.line.id
  const swapValue =
    intoId !== undefined && picked?.price && burnAtomic !== undefined
      ? holdingUsd(burnAtomic, picked.price)
      : undefined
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
      onUseMaximum={maxAmount ? () => setMaxed(true) : undefined}
    />
  )
  const protocolFee = (
    <ProtocolFeeNote
      fee={quoting ? undefined : quoted?.quote.withdrawalFee}
      beneficiary={quoted?.quote.feeBeneficiary}
    />
  )

  const run = async () => {
    if (!valid || quoted === undefined || !line) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    const operationId = moveOperationId()
    const cancel = new AbortController()
    setRunning({ operationId, cancel })
    try {
      const moves = await session.moveCommands?.ready()
      if (!moves) throw new WalletError("account.locked", "moves need a signed-in account")
      if (intoFigures) {
        const toId = intoFigures.line.id
        await moves.vaultSwap(
          line.id,
          toId,
          quoted.amount,
          operationId,
          quoted.quote,
          cancel.signal,
        )
      } else {
        const move = direction === "in" ? moves.add : moves.withdraw
        await move(line.id, quoted.amount, operationId, quoted.quote, cancel.signal)
      }
      outcome.finish()
      if (!left.current) onClose()
    } catch (e) {
      // A cancel taken after the burn went out stops nothing: what the burn then throws is shown.
      const cancelled = cancel.signal.aborted && failureCodeOf(e) === "aborted"
      if (cancelled || isPasskeyCancelled(e)) {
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
  // Out of a vault that can swap, the move picks where it lands.
  const routed = destinations.length > 0
  // The swap's amount step brings its own head.
  const widget = phase === "amount" && routed
  const title = routed ? copy.title.route : copy.title[direction]
  const pickSource = (id: string) => {
    setChosen(id)
    // A destination the new source cannot swap into is dropped, not kept for later.
    if (into && !session.vaultSwapTargets.get().get(id)?.includes(into)) setInto(undefined)
    setMaxed(false)
    setMenu(undefined)
  }
  const pickDestination = (id: string) => {
    setInto(id === MAIN ? undefined : id)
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
    menu: menu === side ? { label: copy[side], items, selected, onPick } : undefined,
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
            onChange: (text) => {
              setMaxed(false)
              setAmount(text)
            },
            note: `${copy.available} ${available === undefined ? "—" : usdAtomicFloor(available)}`,
            max: { onClick: () => setMaxed(true), disabled: !maxAmount },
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
              burnAtomic === undefined || priceError !== undefined
                ? "none"
                : quoted
                ? { figure: usdAtomic(quoted.fee) }
                : "unknown",
            asset: assetChoice(
              intoRow ? vaultTransferAsset(intoRow) : mainTransferAsset(),
              "to",
              toItems,
              into ?? MAIN,
              pickDestination,
            ),
          }}
          errors={problem ? [problem] : []}
          notices={
            <>
              {limitLine}
              {protocolFee}
              {rateNote && (
                <Warning tone={gain === undefined ? "warning" : "info"} title={rateNote} />
              )}
            </>
          }
          button={{
            title: copy.review,
            disabled: !valid,
            onClick: () => {
              setMenu(undefined)
              setPhase("confirm")
            },
          }}
        />
      )}

      {phase === "amount" && !routed && (
        <>
          <div className="ww-fund__fields">
            <MoveVault row={row} choices={choices} onPick={pickSource} />
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{fmt(copy.amountFrom, { account: from })}</span>
              <span>
                {copy.available} <b>{available === undefined ? "—" : usdAtomicFloor(available)}</b>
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
                  onChange={(e) => {
                    setMaxed(false)
                    setAmount(decimalInput(e.target.value))
                  }}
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
            {rateNote && (
              <Warning tone={gain === undefined ? "warning" : "info"} title={rateNote} />
            )}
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
                <b>{moveEstimate(timing, now)}</b>
              </DepositFact>
            </div>
            {overspent && <span className="ww-pay__error">{copy.overspent}</span>}
            {priceError && <span className="ww-pay__error">{priceError}</span>}
            {requoted && <Warning tone="warning" title={requoted} />}
            <p className="ww-sheet__note">{copy.keepOpen}</p>
            {intoRow && <p className="ww-sheet__note">{copy.earnedRestarts}</p>}
            {termsRow?.words && (
              <SavingsTermsAccept
                words={termsRow.words}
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
        <OperationHandOff
          onLeave={leave}
          onCancel={running && !seeded ? () => running.cancel.abort() : undefined}
        />
      )}
    </Modal>
  )
}
