import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { l1TxUrl } from "../../../ui/detailRows"
import { shortL1Addr } from "../../../ui/format"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { Warning } from "../../../ui/Warning"
import { WithdrawToWalletModal } from "../WithdrawToWalletModal/WithdrawToWalletModal"
import { useOxideTuple } from "../useOxideTuple"
import {
  demoWithdrawAmount,
  mintTransakSession,
  parseTransakOrderEvent,
  readTransakOrder,
  startTransakSettlement,
  type TransakOrder,
  type TransakOrderStatus,
} from "../transak"
import copy from "./WithdrawTransakScreen.copy"

const ORDER_POLL_MS = 5_000

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Demo withdrawal to fiat through Transak staging: the widget takes the user through the sell
 * order, then `WithdrawToWalletModal` pays the order's deposit address the order's amount. The
 * local harness settles the order in Sepolia ETH once the withdrawal lands (see `transak.ts`).
 */
export function WithdrawTransakScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw")
  const tuple = useOxideTuple()
  const [widgetUrl, setWidgetUrl] = useState<string>()
  const [error, setError] = useState<string>()
  const [order, setOrder] = useState<TransakOrder>()
  const [sent, setSent] = useState(false)
  const [settleError, setSettleError] = useState<string>()

  useEffect(() => {
    let live = true
    mintTransakSession().then(
      (url) => live && setWidgetUrl(url),
      (e: unknown) => live && setError(fmt(copy.sessionFailed, { reason: reason(e) })),
    )
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (order) return
    const onMessage = (e: MessageEvent) => {
      const parsed = parseTransakOrderEvent(e.origin, e.data)
      if (parsed === "incomplete") setError(copy.incomplete)
      else if (parsed) {
        setError(undefined)
        setOrder(parsed)
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [order])

  const amount = order && demoWithdrawAmount(order)

  const settle = (paid: TransakOrder, paidAmount: string) => {
    setSent(true)
    if (!tuple) {
      setSettleError("the Oxide manifest did not load")
      return
    }
    startTransakSettlement(
      paid.orderId,
      getAddress(tuple.token),
      parseUnits(paidAmount, DEFAULT_DECIMALS),
    ).catch((e: unknown) => setSettleError(reason(e)))
  }

  if (order && sent) {
    return (
      <TransakOrderProgress order={order} settleError={settleError} onDone={() => navigate("/")} />
    )
  }

  if (order && amount) {
    return (
      <WithdrawToWalletModal
        recipient={order.depositAddress}
        walletName={copy.walletName}
        fixedAmount={amount}
        onClose={close}
        onDone={() => settle(order, amount)}
      />
    )
  }

  return (
    <Modal variant="bare" label={copy.title} className="ww-deposit-warning" onClose={close}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={close} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        <small>{copy.subtitle}</small>
      </div>
      {(error ?? (order && !amount)) && (
        <Warning title={error ?? copy.noAmount} tone="error" role="alert" />
      )}
      {widgetUrl ? (
        <iframe
          // The page's cross-origin isolation blocks a frame that does not opt in; Transak doesn't.
          {...{ credentialless: "" }}
          title={copy.walletName}
          src={widgetUrl}
          allow="camera;microphone;payment;clipboard-write"
          referrerPolicy="strict-origin-when-cross-origin"
          style={{ width: "100%", height: 640, border: 0, borderRadius: 12 }}
        />
      ) : (
        !error && <span className="ww-fund__label">{copy.opening}</span>
      )}
    </Modal>
  )
}

/** The order after the burn: Transak's status and the harness's demo settlement. */
function TransakOrderProgress({
  order,
  settleError,
  onDone,
}: {
  order: TransakOrder
  settleError?: string
  onDone: () => void
}) {
  const [status, setStatus] = useState<TransakOrderStatus>()

  useEffect(() => {
    let live = true
    const poll = () =>
      readTransakOrder(order.orderId).then(
        (next) => live && setStatus(next),
        (e: unknown) => console.warn("[transak] order read failed:", e),
      )
    void poll()
    const timer = setInterval(() => void poll(), ORDER_POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [order.orderId])

  const settlement = status?.settlement
  const settlementText = settleError
    ? fmt(copy.settlement.off, { reason: settleError })
    : settlement
    ? copy.settlement[settlement.state as keyof typeof copy.settlement] ?? settlement.state
    : "…"
  const settlementTx = settlement?.txHash ? l1TxUrl(settlement.txHash) : undefined
  const expires = status?.autoExpiresAt
    ? new Date(status.autoExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "…"
  const payout =
    status?.fiatAmount !== undefined ? `${status.fiatAmount} ${status.fiatCurrency ?? ""}` : "…"

  const rows: [string, string][] = [
    [copy.status.order, `${status?.status ?? "…"} · ${shortL1Addr(order.depositAddress)}`],
    [copy.status.expires, expires],
    [copy.status.payout, payout],
    [copy.status.settlement, settlementText],
  ]

  return (
    <Modal variant="bare" label={copy.status.title} className="ww-deposit-warning" onClose={onDone}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onDone} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.status.title}
        </GradientText>
        <small>{copy.status.body}</small>
      </div>
      <div className="ww-fund__fields">
        {rows.map(([label, value]) => (
          <div key={label} className="ww-deposit__input ww-sheet__fact">
            <span>{label}</span>
            <b style={{ fontSize: 14 }}>{value}</b>
          </div>
        ))}
        {settlementTx && (
          <a className="ww-fund__label" href={settlementTx} target="_blank" rel="noreferrer">
            {settlement?.txHash}
          </a>
        )}
        {settlement?.lastError && <span className="ww-pay__error">{settlement.lastError}</span>}
      </div>
      <PrimaryGradientButton
        title={copy.status.done}
        onClick={onDone}
        style={{ width: "100%", height: 48 }}
      />
    </Modal>
  )
}
