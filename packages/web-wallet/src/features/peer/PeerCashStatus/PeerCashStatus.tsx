import { formatUnits } from "viem"
import { UNREAD, WalletError, useStore, type Failure, type PeerCashOut } from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { Warning } from "../../../ui/Warning"
import { appName } from "../PeerCashForm/PeerCashForm"
import shared from "../peerCash.copy"
import copy from "./PeerCashStatus.copy"

const usdc = (atomic: bigint) => formatUnits(atomic, 6)

/**
 * One cash-out. Before its Peer order exists the wallet's own steps show; after, Peer's order
 * drives what shows and what the user can do.
 */
export function PeerCashStatus({
  cashOut,
  busy,
  failure,
  onCancel,
  onDone,
}: {
  cashOut: PeerCashOut
  busy: boolean
  /** The last cancel's failure. */
  failure?: Failure
  onCancel: (depositId: string) => void
  onDone: () => void
}) {
  const { page } = useSession()
  const { depositId } = cashOut
  const read = useStore(depositId && page.peerCash ? page.peerCash.order(depositId) : UNREAD)
  const order = read.status === "ready" ? read.value : undefined
  const preparing = cashOut.relayRequestId
    ? shared.preparing.bridging
    : shared.preparing.withdrawing
  const status = order ? shared.states[order.state] : depositId ? "…" : preparing
  const shown = failure ?? (!depositId ? cashOut.failure : undefined)

  return (
    <>
      <div className="ww-fund__fields">
        <div className="ww-deposit__input ww-sheet__fact">
          <span>{copy.payee}</span>
          <b style={{ fontSize: 14 }}>
            {appName(cashOut.platform)} · {cashOut.payee} · {cashOut.currency}
          </b>
        </div>
        <div className="ww-deposit__input ww-sheet__fact">
          <span>{copy.status}</span>
          <b style={{ fontSize: 14 }}>{status}</b>
        </div>
        <div className="ww-deposit__input ww-sheet__fact">
          <span>{order ? copy.sold : copy.selling}</span>
          <b style={{ fontSize: 14 }}>
            {order
              ? fmt(copy.of, {
                  sold: usdc(order.filledAmount),
                  total: usdc(order.totalAmount),
                })
              : fmt(copy.usdc, { amount: usdc(BigInt(cashOut.amount)) })}
          </b>
        </div>
        {!depositId && <small>{copy.keepOpen}</small>}
        {shown && (
          <span className="ww-pay__error">{errorMessage(new WalletError(shown.code))}</span>
        )}
        {order?.nextActions.includes("withdraw") && (
          <Warning title={copy.cancel} tone="info" role="status">
            <p>{copy.cancelNote}</p>
          </Warning>
        )}
      </div>
      {depositId && order?.nextActions.includes("withdraw") && (
        <PrimaryGradientButton
          title={busy ? copy.cancelling : copy.cancel}
          isDisabled={busy}
          onClick={() => onCancel(depositId)}
          style={{ width: "100%", height: 48 }}
        />
      )}
      <PrimaryGradientButton
        title={copy.done}
        onClick={onDone}
        style={{ width: "100%", height: 48 }}
      />
    </>
  )
}
