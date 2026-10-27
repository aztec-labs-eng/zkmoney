import { useEffect, useRef, useState } from "react"
import { formatUnits, parseUnits } from "viem"
import { SwapFeeError, savingsMoveEta, type SwapQuote } from "@obsidion/front-core"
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
import { decimalInput } from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { Warning } from "../../ui/Warning"
import { DepositFact } from "../../ui/screens/DepositFact"
import { SponsoredActionNotice, useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { useBusyLabel } from "../operations/operations"
import { OperationHandOff } from "../operations/OperationHandOff"
import { useUserFlowActive } from "../provingGate"
import { savingsEtaCopy, useSavingsMoveTiming } from "../savings/savingsMoveTiming"
import { SwapQuoteChangedError, type SwapBalance, type SwapStage } from "./swapsGateway"
import { useSwaps } from "./SwapsProvider"

const QUOTE_DEBOUNCE_MS = 400
/** What the review says a swap takes while the live timing has not loaded. */
const FALLBACK_ESTIMATE = "Usually about 40 min"
/** Figures show at most this many decimals. */
const SHOWN_DECIMALS = 6

export const SWAP_PRIVACY_NOTE =
  "The swap runs publicly on Ethereum: anyone can see the amounts and the market it trades on. " +
  "Nothing on chain links it to your account."

function amountOf(value: bigint | undefined, asset: SwapBalance | undefined): string {
  if (value === undefined || !asset) return "—"
  const [whole, fraction = ""] = formatUnits(value, asset.decimals).split(".")
  const shown = fraction.slice(0, SHOWN_DECIMALS).replace(/0+$/, "")
  return `${whole}${shown ? `.${shown}` : ""} ${asset.symbol}`
}

/** "1 DAI ≈ 0.000333 WETH": what one source token buys at the quote, fees aside. */
function rateLine(quote: SwapQuote, from: SwapBalance, to: SwapBalance): string {
  const one = 10n ** BigInt(from.decimals)
  return `1 ${from.symbol} ≈ ${amountOf((quote.expectedOut * one) / quote.amountIn, to)}`
}

/**
 * Amount entry, review and the sponsored burn of a swap between two of the account's balances. The typed figure is
 * what leaves the source balance; every fee comes out of it and the rest is swapped. The passkey ceremony is the last
 * beat needing the user: `OperationHandOff` then closes the sheet while the proof and the send carry on.
 */
export function SwapSheet({ onClose }: { onClose: () => void }) {
  const source = useSwaps()
  const [balances, setBalances] = useState<SwapBalance[]>()
  const [from, setFrom] = useState<string>()
  const [to, setTo] = useState<string>()
  const [amount, setAmount] = useState("")
  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<SwapStage>("building")
  const [priced, setPriced] = useState<{ key: string; quote?: SwapQuote; error?: string } | null>(
    null,
  )
  const [quoting, setQuoting] = useState(false)
  const [requoted, setRequoted] = useState<string>()
  const cancelled = useRef(false)
  const left = useRef(false)
  const outcome = useProvingOutcome("swap")
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const unsponsored = useSponsoredActionBlock(phase === "confirm")
  const timing = useSavingsMoveTiming()

  useEffect(() => {
    if (!source) return
    let live = true
    source.balances().then(
      (read) => {
        if (!live) return
        setBalances(read)
        setFrom((current) => current ?? read[0]?.role)
        setTo((current) => current ?? read[1]?.role)
      },
      (err) => console.warn("[swaps] balances could not be read:", err),
    )
    return () => {
      live = false
    }
  }, [source])

  const fromAsset = balances?.find((b) => b.role === from)
  const toAsset = balances?.find((b) => b.role === to)
  let atomic: bigint | undefined
  try {
    atomic = fromAsset && amount ? parseUnits(amount, fromAsset.decimals) : undefined
  } catch {
    atomic = undefined
  }
  const overspent = atomic !== undefined && fromAsset !== undefined && atomic > fromAsset.balance
  const key = `${from}:${to}:${atomic}`

  useEffect(() => {
    if (!source || !from || !to || atomic === undefined || atomic <= 0n || overspent) {
      setQuoting(false)
      return
    }
    let stale = false
    setQuoting(true)
    const timer = setTimeout(() => {
      source
        .quote(from, to, atomic)
        .then(
          (quote) => !stale && setPriced({ key, quote }),
          (err: unknown) =>
            !stale &&
            setPriced({
              key,
              error:
                err instanceof SwapFeeError
                  ? `The amount does not cover the swap's fees (${amountOf(err.fees, fromAsset)}).`
                  : "The swap can't be priced right now. Try again in a moment.",
            }),
        )
        .finally(() => !stale && setQuoting(false))
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [source, key, from, to, atomic, overspent, fromAsset])

  const current = priced?.key === key ? priced : null
  const quoted = current?.quote
  const valid = !!quoted && !quoting && !overspent && atomic !== undefined && atomic > 0n
  const figure = (value: bigint | undefined, asset: SwapBalance | undefined) =>
    quoting ? "…" : amountOf(value, asset)
  const estimate = () => {
    if (!timing) return FALLBACK_ESTIMATE
    const now = Date.now()
    const eta = savingsMoveEta(
      { startTime: now },
      { phase: "submitting", startTime: now },
      timing,
      now,
    )
    return eta ? savingsEtaCopy(eta) : FALLBACK_ESTIMATE
  }

  const flip = () => {
    setFrom(to)
    setTo(from)
    setAmount("")
  }

  const run = async () => {
    if (!source || !valid || !quoted || !from || !to) return
    outcome.start("building")
    setRequoted(undefined)
    setPhase("working")
    setStage("building")
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    try {
      await source.swap(from, to, quoted.amount, (next) => {
        // Only here: past the proof the burn is away, and a cancel would erase a real swap.
        if (next === "proving" && cancelled.current) throw cancellation
        outcome.updateStage(next)
        setStage(next)
      })
      outcome.finish()
      if (!left.current) onClose()
    } catch (e) {
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      if (e instanceof SwapQuoteChangedError) {
        if (left.current) return
        setPriced({ key, quote: e.quote })
        setRequoted(e.message)
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", { action: "swap", code: failureCode(e) })
      if (left.current) return
      showReportableError(e, "swap")
      setPhase("confirm")
    }
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }
  const dismiss = phase === "working" ? undefined : onClose

  const fees = (
    <>
      <DepositFact label="Rate">
        <b>{quoted && fromAsset && toAsset ? rateLine(quoted, fromAsset, toAsset) : "—"}</b>
      </DepositFact>
      <DepositFact label="Protocol fee">
        <b>{figure(quoted?.withdrawalFee, fromAsset)}</b>
      </DepositFact>
      <DepositFact label="Network fee">
        <b>{figure(quoted?.relayerTip, fromAsset)}</b>
      </DepositFact>
      <DepositFact label="zk.money fee">
        <b>{quoted?.walletFee ? figure(quoted.walletFee, fromAsset) : quoting ? "…" : "Free"}</b>
      </DepositFact>
      <hr className="ww-divider" />
      <DepositFact label="You receive">
        <b>≈ {figure(quoted?.expectedOut, toAsset)}</b>
      </DepositFact>
      <DepositFact label={`At least (${Number(quoted?.slippageBps ?? 50n) / 100}% slippage)`}>
        <b>{figure(quoted?.minOut, toAsset)}</b>
      </DepositFact>
      <DepositFact label="Estimated time">
        <b>{estimate()}</b>
      </DepositFact>
    </>
  )

  return (
    <Modal
      variant="bare"
      label="Swap"
      className={phase === "confirm" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <>
          <div className="ww-deposit-warning__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
          </div>
          <GradientText size={24} weight={700}>
            Swap
          </GradientText>
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            {!balances ? (
              <p className="ww-sheet__note" role="status">
                <Spinner size={12} color="currentColor" /> Reading your balances…
              </p>
            ) : (
              <div className="ww-move__route">
                <span>
                  <small>From</small>
                  <b>{fromAsset?.symbol}</b>
                </span>
                <button
                  type="button"
                  className="zkm-btn-reset ww-move__swap"
                  aria-label="Swap direction"
                  onClick={flip}
                >
                  <Icon name="payments-arrows-horizontal" size={16} />
                </button>
                <span>
                  <small>To</small>
                  <b>{toAsset?.symbol}</b>
                </span>
              </div>
            )}
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>Amount to swap</span>
              <span>
                Available: <b>{amountOf(fromAsset?.balance, fromAsset)}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label="Amount to swap"
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(decimalInput(e.target.value))}
                />
                <small>{fromAsset?.symbol}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!fromAsset?.balance}
                  onClick={() =>
                    fromAsset && setAmount(formatUnits(fromAsset.balance, fromAsset.decimals))
                  }
                >
                  MAX
                </button>
              </span>
            </label>
            {overspent ? (
              <span className="ww-pay__error">Balance not enough</span>
            ) : (
              current?.error && <span className="ww-pay__error">{current.error}</span>
            )}
            <div className="ww-sheet__facts">{fees}</div>
            {quoting && (
              <p
                className="ww-sheet__note"
                role="status"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <Spinner size={12} color="currentColor" /> Getting a quote…
              </p>
            )}
            <p className="ww-sheet__note">{SWAP_PRIVACY_NOTE}</p>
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
                <b>{amountOf(quoted?.amount, fromAsset)}</b>
              </DepositFact>
              <DepositFact label="To">
                <b>{toAsset?.symbol}</b>
              </DepositFact>
              {fees}
            </div>
            {current?.error && <span className="ww-pay__error">{current.error}</span>}
            {requoted && <Warning tone="warning" title={requoted} />}
            <p className="ww-sheet__note">{SWAP_PRIVACY_NOTE}</p>
            <p className="ww-sheet__note">
              If the price moves past the slippage limit before the swap runs, it does not run and
              your {fromAsset?.symbol} can be recovered.
            </p>
            <p className="ww-sheet__note">Keep this tab open until the swap is sent.</p>
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : "Confirm swap"}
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
