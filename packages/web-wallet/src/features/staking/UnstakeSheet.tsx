import { useEffect, useRef, useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  UNSTAKE_SLIPPAGE_BPS,
  UnstakeFeeError,
  UnstakeTooLargeError,
  useBalance,
  type UnstakeQuote,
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
import { formatAztec } from "./stakingFormat"
import { useStaking } from "./stakingState"
import { waitCopy } from "./unstakeCopy"
import { UnstakeQuoteChangedError, type UnstakeStage } from "./unstakeGateway"

const QUOTE_DEBOUNCE_MS = 400
const ONE = 10n ** 18n
const slippagePercent = `${Number(UNSTAKE_SLIPPAGE_BPS) / 100}%`
/** Fees above this share of the amount get a note before confirm. */
const HIGH_FEE_BPS = 500n

export const UNSTAKE_PRIVACY_NOTICE =
  "By default, zk.money's servers handle your staking transactions and could connect your staking account to your " +
  "zk.money account. To avoid this, set your own node and RPC in Settings → Endpoints."

type Choice = "25" | "50" | "max" | undefined

/**
 * Amount entry, review and send of an unstake. The typed figure is dollars of stake at today's price. What the vault
 * holds free is paid now; the rest joins the exit queue and arrives on its own once validators exit.
 */
export function UnstakeSheet({ onClose }: { onClose: () => void }) {
  const { unstaking, refresh, waitDays } = useStaking()
  const { walletAsset } = useBalance()
  const [context, setContext] = useState<{
    shares: bigint
    assets: bigint
    daiPerShare: bigint
  } | null>(null)
  const [amount, setAmount] = useState("")
  const [pick, setPick] = useState<Choice>()
  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<UnstakeStage>("building")
  const [priced, setPriced] = useState<{
    key: string
    quote?: UnstakeQuote
    error?: string
    max?: bigint
  } | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [requoted, setRequoted] = useState<string>()
  const cancelled = useRef(false)
  const left = useRef(false)
  const outcome = useProvingOutcome("unstake")
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const unsponsored = useSponsoredActionBlock(phase === "confirm")

  useEffect(() => {
    if (!unstaking) return
    let stale = false
    unstaking.context().then(
      (next) => !stale && setContext(next),
      (err) => console.warn("[staking] unstake context failed:", err),
    )
    return () => {
      stale = true
    }
  }, [unstaking])

  const held = context?.shares ?? 0n
  const heldDai = context ? (held * context.daiPerShare) / ONE : 0n
  const sharesFor = (dai: bigint) =>
    !context || context.daiPerShare === 0n ? 0n : (dai * ONE) / context.daiPerShare
  const parsed = parseAmount(amount)
  const typed =
    !amountError(amount) && parsed > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : undefined
  const shares =
    pick === "max"
      ? held
      : pick === "50"
      ? held / 2n
      : pick === "25"
      ? held / 4n
      : typed !== undefined
      ? sharesFor(typed)
      : undefined
  const over = shares !== undefined && shares > held
  const aztecFor = (part: bigint) => (context && held > 0n ? (part * context.assets) / held : 0n)
  const key = shares === undefined || shares === 0n ? "" : shares.toString()

  useEffect(() => {
    if (!unstaking || !key || shares === undefined || over) {
      setPriced(null)
      setQuoting(false)
      return
    }
    let stale = false
    setQuoting(true)
    const timer = setTimeout(() => {
      unstaking
        .quote(shares)
        .then(
          (quote) => !stale && setPriced({ key, quote }),
          (err: unknown) =>
            !stale &&
            setPriced({
              key,
              ...(err instanceof UnstakeTooLargeError
                ? {
                    error: `One unstake moves at most ${usdAtomic(
                      err.maxDai,
                    )} at a time. Unstake that now and the rest right after.`,
                    max: err.maxShares,
                  }
                : {
                    error:
                      err instanceof UnstakeFeeError
                        ? `The amount does not cover the fees (${usdAtomic(err.fee)}).`
                        : FEE_UNAVAILABLE_COPY,
                  }),
            }),
        )
        .finally(() => !stale && setQuoting(false))
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [unstaking, key, shares, over])

  const current = priced?.key === key ? priced : null
  const quoted = current?.quote
  const balance = walletAsset?.balanceAtomic ?? 0n
  const shortForFee = !!quoted?.paid && balance < quoted.paid.amount
  const valid = shares !== undefined && shares > 0n && !over && !!quoted && !quoting && !shortForFee
  const total = quoted ? quoted.nowDai + quoted.laterDaiToday : 0n
  const highFee = !!quoted && total > 0n && quoted.fee * 10_000n > total * HIGH_FEE_BPS
  const money = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomic(value)
  const laterAssets = quoted?.tranches.reduce((sum, t) => sum + t.assets, 0n) ?? 0n
  const parts = quoted?.tranches.length ?? 0

  const run = async () => {
    if (!valid || !unstaking || shares === undefined || !quoted) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    setStage("building")
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    try {
      await unstaking.unstake(shares, quoted, (next) => {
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
      if (e instanceof UnstakeQuoteChangedError) {
        if (left.current) return
        setPriced({ key, quote: e.quote })
        setRequoted(e.message)
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", { action: "unstake", code: failureCode(e) })
      if (left.current) return
      showReportableError(e, "unstake")
      setPhase("confirm")
    }
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }
  const dismiss = phase === "working" ? undefined : onClose

  const split = quoted && (
    <>
      {quoted.nowShares > 0n && (
        <DepositFact label="Now">
          <b>
            {formatAztec(quoted.nowAssets)} (≈ {money(quoted.nowDai)}) · at least{" "}
            {money(quoted.minNowDai)} · usually under an hour
          </b>
        </DepositFact>
      )}
      {parts > 0 && (
        <DepositFact label="Later">
          <b>
            {formatAztec(laterAssets)} (≈ {money(quoted.laterDaiToday)} today) ·{" "}
            {waitCopy(waitDays)}
            {parts > 1 ? ` · in ${parts} parts` : ""}
          </b>
        </DepositFact>
      )}
    </>
  )

  return (
    <Modal
      variant="bare"
      label="Unstake AZTEC"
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
            Unstake AZTEC
          </GradientText>
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>Amount to unstake</span>
              <span>
                Staked:{" "}
                <b>{context ? `${usdAtomic(heldDai)} · ${formatAztec(context.assets)}` : "—"}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label="Amount to unstake"
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder="$0.00"
                  value={pick ? "" : amount}
                  onChange={(e) => {
                    setPick(undefined)
                    setAmount(decimalInput(e.target.value))
                  }}
                />
                <small>
                  {pick && context
                    ? usdAtomic(((shares ?? 0n) * context.daiPerShare) / ONE)
                    : usdFigure(String(Number.isFinite(parsed) ? parsed : 0))}
                  {shares !== undefined &&
                    shares > 0n &&
                    !over &&
                    ` · ${formatAztec(aztecFor(shares))}`}
                </small>
              </span>
              <span className="ww-withdraw__amount-side">
                {(["25", "50", "max"] as const).map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className="zkm-btn-reset ww-withdraw__paste"
                    disabled={held === 0n}
                    aria-pressed={pick === choice}
                    onClick={() => setPick(choice)}
                  >
                    {choice === "max" ? "MAX" : `${choice}%`}
                  </button>
                ))}
              </span>
            </label>
            {over ? (
              <span className="ww-pay__error">That is more than you have staked.</span>
            ) : amountError(amount) && !pick ? (
              <span className="ww-pay__error">{amountError(amount)}</span>
            ) : (
              current?.error && (
                <span className="ww-pay__error">
                  {current.error}{" "}
                  {current.max !== undefined && (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-staking__unstake"
                      onClick={() => {
                        setPick(undefined)
                        setAmount(
                          floorToCents(
                            (current.max! * (context?.daiPerShare ?? 0n)) / ONE,
                            DEFAULT_DECIMALS,
                          ),
                        )
                      }}
                    >
                      Use the maximum
                    </button>
                  )}
                </span>
              )
            )}
            {split}
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Fees</span>
              <b style={{ fontSize: 14 }}>{money(quoted?.fee)}</b>
            </div>
            {quoting && (
              <p
                className="ww-sheet__note"
                role="status"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <Spinner size={12} color="currentColor" /> Getting the price…
              </p>
            )}
            {parts > 0 && (
              <p className="ww-sheet__note">
                The network needs time to free up the rest. It keeps earning until then and arrives
                in your balance on its own.
              </p>
            )}
            {shortForFee && (
              <span className="ww-pay__error">
                Add a little DAI to your balance to unstake: joining the queue costs{" "}
                {money(quoted?.paid?.amount)}.
              </span>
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
              <DepositFact label="Unstake">
                <b>{quoted ? formatAztec(quoted.assets) : "--"}</b>
              </DepositFact>
              {split}
              <DepositFact label="Fees">
                <b>{money(quoted?.fee)}</b>
              </DepositFact>
              <hr className="ww-divider" />
              <DepositFact label="To">
                <b>Main Account</b>
              </DepositFact>
            </div>
            {requoted && <Warning tone="warning" title={requoted} />}
            {highFee && quoted && (
              <Warning
                tone="warning"
                title={`Fees are ${usdAtomic(quoted.fee)} of ${usdAtomic(total)}.`}
              />
            )}
            {parts > 0 && (
              <>
                <p className="ww-sheet__note">
                  <b>This can't be cancelled.</b> The later part keeps earning until it's paid, and
                  can shrink if a validator is penalized.
                </p>
                <p className="ww-sheet__note">
                  It's sold on the day it's ready, at no worse than {slippagePercent} below recent
                  prices, and the DAI arrives in your balance on its own.
                </p>
              </>
            )}
            {quoted && quoted.nowShares > 0n && (
              <p className="ww-sheet__note">
                If the price moves more than {slippagePercent} before it runs, nothing happens and
                your stake stays as it is.
              </p>
            )}
            <p className="ww-sheet__note">{UNSTAKE_PRIVACY_NOTICE}</p>
            <p className="ww-sheet__note">Keep this tab open until it's sent.</p>
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : "Confirm unstake"}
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
