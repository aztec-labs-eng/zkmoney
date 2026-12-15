import { useMemo, useRef, useState } from "react"
import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { moveNowEta, type InvestLineFigures } from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { FactBox, PrimaryGradientButton } from "@obsidion/web-ds"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import {
  TRADE_DIRECTION,
  buyCap,
  selectInvestTradeProblem,
  slippagePercent,
  type InvestTradeRequest,
  type TradeSide,
} from "@obsidion/wallet-features/flows/invest/investTrade"
import {
  openInvestTradeFlow,
  type InvestTradeQuotes,
} from "@obsidion/wallet-features/flows/invest/investTradeFlow"
import { unitsUsd, usdUnits } from "@obsidion/wallet-features/flows/invest/investView"
import { investWithdrawMax } from "@obsidion/wallet-features/flows/invest/investWithdraw"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { useSavingsMoveTiming } from "@obsidion/wallet-features/flows/savings/useSavingsMoveTiming"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { assetFigure } from "@obsidion/wallet-features/format"
import copy from "@obsidion/wallet-features/invest/InvestTradeSheet/InvestTradeSheet.copy"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { tipsOf } from "@obsidion/wallet-features/savings/moveFee"
import { etaPhrase } from "@obsidion/wallet-features/savings/savingsEta"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { useOpenSession, useSession } from "../../../session/session"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import {
  amountError,
  decimalInput,
  floorToCents,
  usdAtomic,
  usdAtomicFloor,
} from "../../parts/format"
import { useProvingOutcome } from "../../parts/hooks"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { Warning } from "../../parts/Warning"

const QUOTE_DEBOUNCE_MS = 400

const PHASE_DEPTH = { form: 0, review: 1, working: 2 } as const

/**
 * A buy or a sale of an investing asset: the amount, in dollars for a buy and in the asset for a
 * sale, a review of what the network fee leaves and the least the order lands, then the burn. The
 * person leaves once the burn is with the chain, and Invest follows the order from there.
 */
export function InvestTradeSheet({
  line,
  side,
  quotes,
  onClose,
}: {
  line: InvestLineFigures
  side: TradeSide
  /** Prices the order: the signed-in account's. */
  quotes: InvestTradeQuotes
  onClose: () => void
}) {
  const session = useSession()
  const analytics = useAnalytics()
  const { asset, units } = line
  const words = copy[side]
  const buying = side === "buy"
  const symbol = assetSymbol(session.page.config.investCopy, asset.id)
  const percent = slippagePercent(asset.trade?.maxSlippageBps ?? 0)
  const wallet = useStore(session.balances.view)
  const walletCap = useTxAmountCap(session)
  const timing = useSavingsMoveTiming(session)
  const now = useStore(session.page.wallClock)
  const nowEta = timing && moveNowEta(timing, now)
  const eta = nowEta ? etaPhrase(nowEta.seconds) : copy.fallbackEta

  const unitsOf = (atomic: bigint | undefined) =>
    atomic === undefined ? copy.noFigure : assetFigure(atomic, asset.decimals, symbol)
  /** The asset's figure beside its worth in dollars, once the asset's price is read. */
  const priced = (atomic: bigint | undefined) => {
    const usd = atomic === undefined ? undefined : unitsUsd(atomic, asset.decimals, line.price)
    return usd ? fmt(copy.priced, { amount: unitsOf(atomic), usd }) : unitsOf(atomic)
  }
  const dollars = (atomic: bigint | undefined, figure = usdAtomicFloor) =>
    atomic === undefined ? copy.noFigure : figure(atomic)
  /** A figure of what the order burns, and one of what it lands. */
  const spent = buying ? dollars : priced
  const landed = buying ? priced : dollars

  // A buy spends the Wallet's dollars, up to its bridge's limit; a sale the asset, up to its own.
  const decimals = buying ? DEFAULT_DECIMALS : asset.decimals
  const available = buying
    ? wallet.readThisSession
      ? wallet.main?.atomic ?? 0n
      : undefined
    : units
  const cap = buying ? buyCap(walletCap) : asset.txAmountCap
  const max = investWithdrawMax(available, cap)
  const maxText =
    max === undefined
      ? undefined
      : buying
      ? floorToCents(max, decimals)
      : formatUnits(max, decimals)

  const [amount, setAmount] = useState("")
  const [maxed, setMaxed] = useState(false)
  const left = useRef(false)
  // While Max stands the order takes all it may.
  if (maxed && maxText !== undefined && maxText !== amount) setAmount(maxText)
  const typedError = amountError(amount, buying ? undefined : decimals)
  const atomic = amount && !typedError ? parseUnits(amount, decimals) : undefined
  const fits = atomic !== undefined && atomic > 0n && atomic <= (available ?? 0n) && atomic <= cap
  const request = useMemo<InvestTradeRequest | undefined>(
    () =>
      fits && atomic !== undefined
        ? { asset: asset.id, direction: TRADE_DIRECTION[side], amount: atomic }
        : undefined,
    [asset.id, atomic, fits, side],
  )
  const quote = useLookup(request, quotes, { delayMs: QUOTE_DEBOUNCE_MS })
  const quoted = quote.status === "answered" ? quote.value : undefined
  const problem = selectInvestTradeProblem({ amount: atomic, available, cap }, quote, tipsOf)

  const outcome = useProvingOutcome("savings")
  const flow = useScreenFlow(
    {
      requote: quote.retry,
      cancelled: isPasskeyCancelled,
      failed: (error: unknown) => {
        actionFailed(analytics.fireEvent, `invest:${side}`, error)
        if (!left.current) session.page.platform.errors.report(error, `invest:${side}`)
      },
    },
    (latest) => openInvestTradeFlow(session, latest),
  )
  const { phase, requoted } = useStore(flow.state)
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(phase === "review")

  const confirm = async () => {
    if (!request || !quoted) return
    outcome.start("building")
    const sent = await flow.confirm(request, quoted)
    outcome.finish()
    if (sent && !left.current) onClose()
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }

  const problemLine =
    typedError ??
    (problem?.kind === "overspent"
      ? fmt(copy.overspent, { available: buying ? dollars(available) : unitsOf(available) })
      : problem?.kind === "limit"
      ? fmt(copy.limit, { limit: buying ? dollars(cap) : unitsOf(cap) })
      : problem?.kind === "fee"
      ? problem.fee === undefined
        ? copy.feeOverAmount
        : fmt(copy.feeNotCovered, {
            fee: buying ? usdAtomic(problem.fee) : unitsOf(problem.fee),
          })
      : problem?.kind === "unquoted"
      ? copy.unquoted
      : undefined)
  const fee = {
    label: copy.fee,
    value: buying ? dollars(quoted?.relayerTip, usdAtomic) : priced(quoted?.relayerTip),
  }
  const receives = {
    label: copy.receives,
    value: quoted ? fmt(copy.approx, { amount: landed(quoted.conversionOut) }) : copy.noFigure,
  }
  const arrival = fmt(words.arrival, { symbol, eta })
  const unit = buying ? copy.buy.unit : symbol
  // What the typed amount comes to: the asset a buy's dollars get, or a sale's worth in dollars.
  const bought =
    buying && atomic !== undefined ? usdUnits(atomic, asset.decimals, line.price) : undefined
  const worth =
    atomic === undefined
      ? undefined
      : buying
      ? bought === undefined
        ? undefined
        : unitsOf(bought)
      : unitsUsd(atomic, decimals, line.price)
  const dismiss = phase === "working" ? undefined : onClose

  return (
    <Modal
      variant="bare"
      label={fmt(words.label, { symbol })}
      className={phase === "review" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      step={phase}
      stepDepth={PHASE_DEPTH[phase]}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <SheetHeader
          title={fmt(words.title, { symbol })}
          onBack={phase === "review" && !busy ? flow.back : undefined}
          onClose={dismiss}
          backLabel={copy.back}
          closeLabel={copy.close}
        />
      )}

      {phase === "form" && (
        <>
          <div className="ww-fund__fields">
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{copy.amountLabel}</span>
              <span>
                {copy.available}{" "}
                <b data-testid="invest-trade-available">
                  {buying ? dollars(available) : unitsOf(available)}
                </b>
              </span>
            </span>
            <label
              className="ww-deposit__input ww-fund__amount zkm-field-focus"
              data-testid="invest-trade-amount"
            >
              <span>
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-autofocus
                  aria-label={fmt(words.amountField, { symbol })}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => {
                    setMaxed(false)
                    setAmount(decimalInput(e.target.value))
                  }}
                />
                <small>{worth ? fmt(copy.unitWorth, { unit, worth }) : unit}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!max}
                  onClick={() => setMaxed(true)}
                >
                  {copy.max}
                </button>
              </span>
            </label>
            {problemLine && (
              <span className="ww-pay__error" data-testid="invest-trade-problem">
                {problemLine}
              </span>
            )}
            <FactBox facts={[fee]} summary={[receives]} />
            <p className="ww-sheet__note">{arrival}</p>
          </div>
          <PrimaryGradientButton
            title={copy.review}
            isDisabled={!quoted}
            onClick={() => {
              // The review shows one amount: Max no longer follows the balance.
              setMaxed(false)
              flow.review()
            }}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "review" && (
        <>
          <div className="ww-fund__fields">
            <FactBox
              facts={[
                { label: copy.from, value: words.from },
                { label: copy.to, value: words.to },
                { label: copy.amount, value: spent(quoted && request?.amount) },
                fee,
              ]}
              summary={[receives, { label: copy.atLeast, value: landed(quoted?.conversionMinOut) }]}
            />
            {requoted && <Warning tone="warning" title={copy.requoted} />}
            <p className="ww-sheet__note">
              {arrival} {fmt(words.waits, { percent })}
            </p>
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : fmt(words.confirm, { symbol })}
            isDisabled={!quoted || busy || !!unsponsored}
            onClick={() => void confirm()}
            style={{ width: "100%" }}
          />
        </>
      )}

      {phase === "working" && (
        <OperationHandOff onLeave={leave} title={fmt(words.working, { symbol })} />
      )}
    </Modal>
  )
}
