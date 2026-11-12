import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useStore, type PeerCashOut } from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { fireEvent } from "../../../lib/analytics"
import { useSession } from "../../../session/session"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { useOpened, useScreenFlow } from "../../../ui/useScreenFlow"
import { PeerCashForm, appName } from "../../peer/PeerCashForm/PeerCashForm"
import { PeerCashStatus } from "../../peer/PeerCashStatus/PeerCashStatus"
import shared from "../../peer/peerCash.copy"
import { WithdrawFlow } from "../WithdrawFlow/WithdrawFlow"
import { useWithdrawals } from "../useWithdrawals"
import copy from "./WithdrawPeerScreen.copy"
import { openPeerCashFlow } from "./peerCashFlow"

const newestFirst = (records: readonly PeerCashOut[]) =>
  [...records].sort((a, b) => b.createdAt - a.createdAt)

/**
 * Sells USDC through Peer Cash, as a sheet over the method step: the account's sales, a new
 * sale's form, its withdrawal to the sale's own account, and its status.
 */
export function WithdrawPeerScreen() {
  const close = useBack("/withdraw/fiat")
  const session = useSession()
  const { peerCashOuts, sipaKeys, page } = session
  useOpened(() => fireEvent("withdraw_opened", { method: "peer" }))

  if (!peerCashOuts || !page.peerCash) {
    return (
      <Sheet title={copy.title} subtitle={copy.unavailable} onClose={close}>
        {null}
      </Sheet>
    )
  }
  return (
    <PeerCashSheet
      cashOuts={peerCashOuts}
      deps={{ keys: sipaKeys ?? null, peerCash: page.peerCash.open, cashOuts: peerCashOuts }}
      onClose={close}
    />
  )
}

function PeerCashSheet({
  cashOuts,
  deps,
  onClose,
}: {
  cashOuts: NonNullable<ReturnType<typeof useSession>["peerCashOuts"]>
  deps: Omit<Parameters<typeof openPeerCashFlow>[0], "hasCashOuts">
  onClose: () => void
}) {
  const navigate = useNavigate()
  const { page } = useSession()
  const { records } = useStore(cashOuts.view)
  // A withdrawal's detail sheet opens this on its sale.
  const open = (useLocation().state as { sale?: number } | null)?.sale
  const flow = useScreenFlow({ ...deps, hasCashOuts: records.length > 0, open }, (latest) =>
    openPeerCashFlow(latest()),
  )
  const s = useStore(flow.state)
  const [typed, setTyped] = useState("")
  const shown = records.find((r) => r.index === s.index)
  const { records: withdrawals } = useWithdrawals()

  if (s.view === "withdraw" && s.address) {
    const { address, index } = s
    const chosen = { recipient: address, name: copy.walletName, unsaved: true }
    return (
      <WithdrawFlow
        entry={{ ...chosen, atAmount: true }}
        routes={[]}
        l1ChainId={page.config.l1ChainId}
        start={{ chosen, coin: "USDC", amount: typed, side: "to" }}
        onClose={() => {
          const paid = withdrawals.some((w) => w.recipient.toLowerCase() === address.toLowerCase())
          if (paid && index !== undefined) flow.status(index)
          else void flow.abandon()
        }}
      />
    )
  }

  return (
    <Sheet
      title={s.view === "list" ? copy.list.title : copy.title}
      subtitle={s.view === "form" ? copy.subtitle : undefined}
      onClose={onClose}
    >
      {s.view === "list" && (
        <>
          <div className="ww-paymethods">
            {newestFirst(records).map((r) => (
              <button
                key={r.index}
                type="button"
                className="zkm-btn-reset zkm-pressable ww-deposit__connect"
                onClick={() => flow.status(r.index)}
              >
                <span className="ww-deposit__connect-text">
                  <b>
                    {appName(r.platform)} · {r.payee}
                  </b>
                  <span>
                    {r.depositId
                      ? shared.preparing.listed
                      : r.relayRequestId
                      ? shared.preparing.bridging
                      : shared.preparing.withdrawing}
                  </span>
                </span>
                <span style={{ marginLeft: "auto", display: "flex" }}>
                  <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
                </span>
              </button>
            ))}
          </div>
          <PrimaryGradientButton
            title={copy.list.new}
            onClick={() => flow.show("form")}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}
      {s.view === "form" && (
        <PeerCashForm
          busy={s.busy}
          failure={s.failure}
          onSubmit={(sale, amount, entered) => {
            setTyped(entered)
            void flow.sell(sale, amount)
          }}
        />
      )}
      {s.view === "status" && shown && (
        <PeerCashStatus
          cashOut={shown}
          busy={s.busy}
          failure={s.failure}
          onCancel={(depositId) =>
            void flow
              .cancel(shown.index, depositId)
              .then(() => page.peerCash?.order(depositId).refresh())
          }
          onDone={() => navigate("/")}
        />
      )}
    </Sheet>
  )
}

function Sheet({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <Modal variant="bare" label={title} className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
        {subtitle && <small>{subtitle}</small>}
      </div>
      {children}
    </Modal>
  )
}
