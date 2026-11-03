import { useEffect, useState } from "react"
import { formatUnits, parseUnits } from "viem"
import { GradientText, PrimaryGradientButton, Spinner, TopNavIconButton } from "@obsidion/web-ds"
import type { CashOutEstimate, CashOutPayout, CashOutRecord } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import { usdFigure } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import type { CashOutApp } from "../../peer/peerCash"
import type { WithdrawStage } from "../withdrawGateway"
import copy from "./WithdrawCashOutScreen.copy"

const DAI = 18
const USDC = 6

export interface CashOutSheetProps {
  apps: readonly CashOutApp[]
  /** DAI the user holds; undefined while it loads. */
  balance?: bigint
  minimum: bigint
  cashOuts: readonly CashOutRecord[]
  /** USDC an `amount` of DAI lists on Peer, after the route's gas and tip. */
  listed(amount: bigint): bigint
  estimate(amount: bigint, platform: string, currency: string): Promise<CashOutEstimate>
  start(
    amount: bigint,
    payouts: readonly CashOutPayout[],
    onStage: (stage: WithdrawStage) => void,
  ): Promise<void>
  stop(id: string): void
  onClose(): void
}

const parse = (text: string): bigint | undefined => {
  try {
    return /^\d*\.?\d*$/.test(text) && text !== "" && text !== "."
      ? parseUnits(text, DAI)
      : undefined
  } catch {
    return undefined
  }
}

/** Where a cash-out is, in words. */
export function cashOutStatus(record: CashOutRecord): string {
  const sold = usdFigure(formatUnits(record.sold ?? 0n, USDC))
  const listed = usdFigure(formatUnits(record.listed ?? 0n, USDC))
  if (record.phase === "selling")
    return fmt(record.stopping ? copy.phase.stopping : copy.phase.selling, { sold, listed })
  return copy.phase[record.phase]
}

/**
 * The cash-out sheet: the apps buyers pay through and the user's handle on each, the amount, and what buyers would pay
 * for it; below, the cash-outs already running.
 */
export function CashOutSheet(props: CashOutSheetProps) {
  const { apps, balance, minimum } = props
  const [handles, setHandles] = useState<Record<string, string>>({})
  const [amountText, setAmountText] = useState("")
  const [stage, setStage] = useState<WithdrawStage>()
  const [result, setResult] = useState<"started" | "failed">()
  const [estimate, setEstimate] = useState<CashOutEstimate>()

  const picked = apps.filter((app) => handles[app.platform] !== undefined)
  const payouts: CashOutPayout[] = picked.flatMap((app) => {
    const payee = handles[app.platform]?.trim()
    return payee ? [{ platform: app.platform, currencies: app.currencies, payee }] : []
  })
  const amount = parse(amountText)
  const tooSmall = amount !== undefined && amount < minimum
  const tooLarge = amount !== undefined && balance !== undefined && amount > balance
  const ready =
    !!amount && !tooSmall && !tooLarge && payouts.length === picked.length && payouts.length > 0

  const first = payouts[0]
  const firstCurrency = first?.currencies[0]
  useEffect(() => {
    setEstimate(undefined)
    if (!amount || tooSmall || !first || !firstCurrency) return
    let live = true
    const usdc = props.listed(amount)
    if (usdc === 0n) return
    props.estimate(usdc, first.platform, firstCurrency).then(
      (next) => live && setEstimate(next),
      () => {},
    )
    return () => {
      live = false
    }
    // Re-estimate on the inputs it reads, not on each render's new payout objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountText, first?.platform, firstCurrency])

  const toggle = (platform: string) =>
    setHandles(({ [platform]: had, ...rest }) =>
      had === undefined ? { ...rest, [platform]: "" } : rest,
    )

  const run = async () => {
    if (!ready || !amount) return
    setResult(undefined)
    setStage("building")
    try {
      await props.start(amount, payouts, setStage)
      setResult("started")
      setAmountText("")
    } catch (err) {
      console.warn("[cashOut] did not start:", err)
      setResult("failed")
    } finally {
      setStage(undefined)
    }
  }

  return (
    <Modal variant="bare" label={copy.title} className="ww-deposit-warning" onClose={props.onClose}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={props.onClose} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        <small>{copy.subtitle}</small>
      </div>
      <div className="ww-fund__fields">
        <span className="ww-cashout__label">{copy.appsLabel}</span>
        <div className="ww-peer-methods" data-testid="cashout-apps">
          {apps.map((app) => (
            <button
              key={app.platform}
              type="button"
              className="zkm-btn-reset zkm-pressable ww-peer-method"
              aria-pressed={handles[app.platform] !== undefined}
              data-testid={`cashout-app-${app.platform}`}
              onClick={() => toggle(app.platform)}
            >
              <b>{app.name}</b>
              <small>{app.currencies.join(", ")}</small>
            </button>
          ))}
        </div>
        {picked.map((app) => (
          <label key={app.platform} className="ww-withdraw__field">
            <span>{app.name}</span>
            <span className="ww-withdraw__box">
              <input
                aria-label={app.name}
                placeholder={copy.payeeHints[app.platform]}
                spellCheck={false}
                value={handles[app.platform] ?? ""}
                onChange={(e) => setHandles((h) => ({ ...h, [app.platform]: e.target.value }))}
              />
            </span>
          </label>
        ))}
        <label className="ww-withdraw__field">
          <span>
            {copy.amountLabel}
            {balance !== undefined && (
              <small className="ww-cashout__balance">
                {fmt(copy.balance, { balance: usdFigure(formatUnits(balance, DAI)) })}
              </small>
            )}
          </span>
          <span className="ww-withdraw__box">
            <input
              aria-label={copy.amountLabel}
              inputMode="decimal"
              placeholder={copy.amountPlaceholder}
              value={amountText}
              onChange={(e) => setAmountText(e.target.value.replace(/[^\d.]/g, ""))}
            />
          </span>
        </label>
        {tooSmall && (
          <span className="ww-pay__error">
            {fmt(copy.minimum, { minimum: usdFigure(formatUnits(minimum, DAI)) })}
          </span>
        )}
        {tooLarge && <span className="ww-pay__error">{copy.overBalance}</span>}
        {ready && (
          <div className="ww-deposit__facts" data-testid="cashout-facts">
            <div className="ww-sheet__fact">
              <span>{copy.receive}</span>
              <b>
                {estimate && firstCurrency
                  ? fmt(copy.receiveValue, {
                      amount: estimate.receive.toFixed(2),
                      currency: firstCurrency,
                    })
                  : "…"}
              </b>
            </div>
            <div className="ww-sheet__fact">
              <span>{copy.gas}</span>
              <b>{copy.gasValue}</b>
            </div>
            {estimate?.eta && (
              <div className="ww-sheet__fact">
                <span>{copy.firstSale}</span>
                <b>{estimate.eta}</b>
              </div>
            )}
            {estimate?.stale && <small>{copy.stale}</small>}
          </div>
        )}
        {result === "started" && <p className="ww-deposit__note">{copy.started}</p>}
        {result === "failed" && <span className="ww-pay__error">{copy.failed}</span>}
      </div>
      {stage ? (
        <p className="ww-deposit__note" role="status">
          <Spinner size={12} /> {copy.working[stage]}
        </p>
      ) : (
        <PrimaryGradientButton
          title={fmt(copy.start, { amount: amount ? usdFigure(formatUnits(amount, DAI)) : "" })}
          testId="cashout-start"
          isDisabled={!ready}
          onClick={() => void run()}
          style={{ width: "100%", height: 48 }}
        />
      )}
      {props.cashOuts.length > 0 && (
        <section className="ww-cashout__list" data-testid="cashout-list">
          <span className="ww-cashout__label">{copy.yours}</span>
          {props.cashOuts.map((record) => (
            <div key={record.id} className="ww-cashout__row">
              <span>
                <b>{usdFigure(formatUnits(record.amount, DAI))}</b>
                <small>{cashOutStatus(record)}</small>
              </span>
              {record.phase === "selling" && !record.stopping && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit__link"
                  onClick={() => props.stop(record.id)}
                >
                  {copy.stop}
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </Modal>
  )
}
