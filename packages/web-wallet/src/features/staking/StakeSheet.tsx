import { useEffect, useRef, useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  STAKE_SLIPPAGE_BPS,
  StakeFeeError,
  useBalance,
  type StakeQuote,
} from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  usdAtomic,
  usdFigure,
} from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { Warning } from "../../ui/Warning"
import { DepositFact } from "../../ui/screens/DepositFact"
import { SponsoredActionNotice, useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { useBusyLabel } from "../operations/operations"
import { OperationHandOff } from "../operations/OperationHandOff"
import { useUserFlowActive } from "../provingGate"
import { FEE_UNAVAILABLE_COPY } from "../withdraw/withdrawQuote"
import { LimitNotice, usdFigureGrouped } from "../limits/publicLimit"
import { withdrawalLimitProblem, withdrawalMaxAtomic } from "../limits/withdrawalLimit"
import { STAKE_MIN_ATOMIC, formatAztec, minimumAssets } from "./stakingFormat"
import { waitCopy } from "./unstakeCopy"
import { StakeQuoteChangedError, type StakeStage, useStaking } from "./stakingState"

const QUOTE_DEBOUNCE_MS = 400

const slippagePercent = `${Number(STAKE_SLIPPAGE_BPS) / 100}%`

export const stakeExitTerms = (waitDays: number | undefined) =>
  `Unstaking takes under an hour when the vault has free funds. Otherwise it takes ${waitCopy(
    waitDays,
  )}.`

/** What "Max" leaves in the balance, so an unstake can always pay its small fees. */
export const STAKE_MAX_RESERVE_ATOMIC = 10n * 10n ** 18n

/**
 * Amount entry, review and the sponsored burn of a stake. The typed figure is the DAI that leaves the balance; the
 * fee comes out of it and the rest is swapped to AZTEC and staked. `OperationHandOff` closes the sheet once the
 * passkey ceremony is done, while the proof and the send carry on under the bell.
 */
export function StakeSheet({ onClose }: { onClose: () => void }) {
  const { source, refresh, waitDays } = useStaking()
  const { walletAsset, assetsLoaded } = useBalance()
  const [amount, setAmount] = useState("")
  const [maxed, setMaxed] = useState(false)
  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<StakeStage>("building")
  const [priced, setPriced] = useState<{ key: string; quote?: StakeQuote; error?: string } | null>(
    null,
  )
  const [quoting, setQuoting] = useState(false)
  const [requoted, setRequoted] = useState<string>()
  const cancelled = useRef(false)
  const left = useRef(false)
  const outcome = useProvingOutcome("stake")
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const unsponsored = useSponsoredActionBlock(phase === "confirm")

  const available = walletAsset?.balanceAtomic ?? 0n
  const afterReserve =
    available > STAKE_MAX_RESERVE_ATOMIC ? available - STAKE_MAX_RESERVE_ATOMIC : 0n
  const portalMax = withdrawalMaxAtomic(available) ?? 0n
  const maxValue = portalMax < afterReserve ? portalMax : afterReserve
  const maxAmount =
    assetsLoaded && maxValue > 0n ? floorToCents(maxValue, DEFAULT_DECIMALS) : undefined
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)
  const parsed = parseAmount(amount)
  const typed =
    !amountError(amount) && parsed > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : undefined
  const atomic = maxed && maxAmount !== undefined ? maxValue : typed
  const overspent = assetsLoaded && atomic !== undefined && atomic > available
  const tooSmall = atomic !== undefined && atomic < STAKE_MIN_ATOMIC
  const limitProblem = atomic === undefined ? undefined : withdrawalLimitProblem(atomic)
  const key = atomic === undefined ? "" : atomic.toString()

  useEffect(() => {
    if (!source || !key || atomic === undefined || overspent || tooSmall || limitProblem) {
      setPriced(null)
      setQuoting(false)
      return
    }
    let stale = false
    setQuoting(true)
    const timer = setTimeout(() => {
      source
        .quote(atomic)
        .then(
          (quote) => !stale && setPriced({ key, quote }),
          (err: unknown) =>
            !stale &&
            setPriced({
              key,
              error:
                err instanceof StakeFeeError
                  ? `The amount does not cover the L1 fee (${usdAtomic(err.fee)}).`
                  : FEE_UNAVAILABLE_COPY,
            }),
        )
        .finally(() => !stale && setQuoting(false))
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [source, key, atomic, overspent, tooSmall, limitProblem])

  const current = priced?.key === key ? priced : null
  const quoted = current?.quote
  const valid =
    atomic !== undefined && !overspent && !tooSmall && !limitProblem && !!quoted && !quoting
  const fee = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomic(value)
  const aztec = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "--" : formatAztec(value)

  const run = async () => {
    if (!valid || !source || atomic === undefined) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    setStage("building")
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    try {
      await source.stake(atomic, (next) => {
        if (next === "proving" && cancelled.current) throw cancellation
        outcome.updateStage(next)
        setStage(next)
      })
      outcome.finish()
      refresh()
      if (!left.current) onClose()
    } catch (e) {
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      if (e instanceof StakeQuoteChangedError) {
        if (left.current) return
        setPriced({ key, quote: e.quote })
        setRequoted(e.message)
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", { action: "stake", code: failureCode(e) })
      if (left.current) return
      showReportableError(e, "stake")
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
      label="Stake AZTEC"
      className={phase === "confirm" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <>
          <div className="ww-deposit-warning__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
          </div>
          {phase === "confirm" && (
            <span className="ww-deposit__connect-icon">
              <Icon name="earn" size={24} color="#fff" />
            </span>
          )}
          <GradientText size={24} weight={700}>
            Stake AZTEC
          </GradientText>
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>Amount to stake</span>
              <span>
                Available: <b>{assetsLoaded ? usdAtomic(available) : "—"}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label="Amount to stake"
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
                  MAX
                </button>
              </span>
            </label>
            {overspent ? (
              <span className="ww-pay__error">Balance not enough</span>
            ) : tooSmall ? (
              <span className="ww-pay__error">
                The least you can stake is {usdAtomic(STAKE_MIN_ATOMIC)}.
              </span>
            ) : limitProblem ? (
              <LimitNotice
                operation="withdrawal"
                problem={limitProblem}
                maximum={maxAmount && usdFigureGrouped(maxAmount)}
                onUseMaximum={maxAmount ? () => setMaxed(true) : undefined}
              />
            ) : amountError(amount) ? (
              <span className="ww-pay__error">{amountError(amount)}</span>
            ) : (
              current?.error && <span className="ww-pay__error">{current.error}</span>
            )}
            <div className="ww-deposit__input ww-sheet__fact">
              <span>L1 fee</span>
              <b style={{ fontSize: 14 }}>{fee(quoted?.fee)}</b>
            </div>
            <div className="ww-deposit__input ww-sheet__fact">
              <span>You stake</span>
              <b style={{ fontSize: 14 }}>≈ {aztec(quoted?.assets)}</b>
            </div>
            {quoting && (
              <p
                className="ww-sheet__note"
                role="status"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <Spinner size={12} color="currentColor" /> Getting fee…
              </p>
            )}
            <p className="ww-sheet__note">{stakeExitTerms(waitDays)}</p>
            {maxed && (
              <p className="ww-sheet__note">
                We keep {usdAtomic(STAKE_MAX_RESERVE_ATOMIC)} in your balance so you can unstake
                later. You can still spend it.
              </p>
            )}
          </div>
          <PrimaryGradientButton
            title="Review"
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
              <DepositFact label="From">
                <b>Main Account</b>
              </DepositFact>
              <DepositFact label="Amount">
                <b>{fee(atomic)}</b>
              </DepositFact>
              <DepositFact label="L1 fee">
                <b>{fee(quoted?.fee)}</b>
              </DepositFact>
              <hr className="ww-divider" />
              <DepositFact label="You stake">
                <b>≈ {aztec(quoted?.assets)}</b>
              </DepositFact>
              <DepositFact label="Minimum received">
                <b>{aztec(quoted && minimumAssets(quoted))}</b>
              </DepositFact>
            </div>
            {current?.error && <span className="ww-pay__error">{current.error}</span>}
            {requoted && <Warning tone="warning" title={requoted} />}
            <p className="ww-sheet__note">{stakeExitTerms(waitDays)}</p>
            <p className="ww-sheet__note">
              If the price moves more than {slippagePercent} before your stake runs, it doesn't go
              through and your funds stay recoverable.
            </p>
            <p className="ww-sheet__note">Keep this tab open until the stake is sent.</p>
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : "Confirm stake"}
            isDisabled={!valid || busy || !!unsponsored}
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
