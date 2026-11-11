import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { UNREAD, useStore } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { useSession } from "../../../session/session"
import { shortL1Addr } from "../../../ui/format"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { Warning } from "../../../ui/Warning"
import { WithdrawFlow } from "../WithdrawFlow/WithdrawFlow"
import { useWithdrawals } from "../useWithdrawals"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { demoWithdrawAmount, transakRamp, type TransakOrder } from "../transak"
import copy from "./WithdrawTransakScreen.copy"
import { openTransakFlow } from "./transakFlow"

/**
 * Demo withdrawal to fiat through Transak staging: the widget takes the user through the sell
 * order, then `WithdrawFlow` opens on the order's deposit address and amount.
 */
export function WithdrawTransakScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw/fiat")
  const flow = useScreenFlow(undefined, () => openTransakFlow(transakRamp))
  const { widgetUrl, failed, order } = useStore(flow.state)
  const [sent, setSent] = useState(false)
  const { page } = useSession()
  const { records: withdrawals } = useWithdrawals()
  const error =
    failed === "session"
      ? copy.sessionFailed
      : failed === "incomplete"
      ? copy.incomplete
      : undefined

  const amount = order && demoWithdrawAmount(order)

  if (order && sent) {
    return <TransakOrderProgress order={order} onDone={() => navigate("/")} />
  }

  if (order && amount) {
    const to = order.depositAddress
    const chosen = { recipient: to, name: copy.walletName, unsaved: true }
    return (
      <WithdrawFlow
        entry={{ ...chosen, atAmount: true }}
        routes={[]}
        l1ChainId={page.config.l1ChainId}
        start={{ chosen, amount, side: "to" }}
        onClose={() => {
          if (withdrawals.some((w) => w.recipient.toLowerCase() === to.toLowerCase())) setSent(true)
          else close()
        }}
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

/** The order after the burn: Transak's status. */
function TransakOrderProgress({ order, onDone }: { order: TransakOrder; onDone: () => void }) {
  const read = useStore(useSession().page.transakOrder?.(order.orderId) ?? UNREAD)
  const status = read.status === "ready" ? read.value : undefined

  const expires = status?.autoExpiresAt
    ? new Date(status.autoExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "…"
  const payout =
    status?.fiatAmount !== undefined ? `${status.fiatAmount} ${status.fiatCurrency ?? ""}` : "…"

  const rows: [string, string][] = [
    [copy.status.order, `${status?.status ?? "…"} · ${shortL1Addr(order.depositAddress)}`],
    [copy.status.expires, expires],
    [copy.status.payout, payout],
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
      </div>
      <PrimaryGradientButton
        title={copy.status.done}
        onClick={onDone}
        style={{ width: "100%", height: 48 }}
      />
    </Modal>
  )
}
