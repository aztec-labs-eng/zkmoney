import { formatUnits } from "viem"
import { UNREAD, WalletError, useStore, type Failure, type PeerCashOut } from "@obsidion/front-core"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { originAddressUrl } from "../../../lib/explorer"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { L1AddressLabel } from "../../../ui/L1AddressLabel"
import { appName } from "../PeerCashForm/PeerCashForm"
import shared from "../peerCash.copy"
import { peerOrderUrl, peerOrderView } from "../peerOrder"
import copy from "./PeerCashStatus.copy"

const usdc = (atomic: bigint) => formatUnits(atomic, 6)
const BASE_CHAIN_ID = 8453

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
  const view = order && peerOrderView(order)
  const status = view ? view.status : depositId ? "…" : preparing
  const shown = failure ?? (!depositId ? cashOut.failure : undefined)
  const cancellable = !!order?.nextActions.includes("withdraw") && !!view && view.unsold > 0n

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
        {view && view.received.length > 0 && (
          <div className="ww-deposit__input ww-sheet__fact">
            <span>{copy.received}</span>
            <b style={{ fontSize: 14 }}>{view.received.join(" + ")}</b>
          </div>
        )}
        {view && view.unsold > 0n && (
          <div className="ww-deposit__input ww-sheet__fact">
            <span>{copy.unsold}</span>
            <b style={{ fontSize: 14 }}>{fmt(copy.usdc, { amount: usdc(view.unsold) })}</b>
          </div>
        )}
        {depositId && (
          <div className="ww-deposit__input ww-sheet__fact">
            <span>{copy.order}</span>
            <a
              href={peerOrderUrl(depositId)}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 14 }}
            >
              {copy.onPeer} <Icon name="share-box" size={16} />
            </a>
          </div>
        )}
        {cashOut.address && (
          <div className="ww-deposit__input ww-sheet__fact">
            <span>{copy.account}</span>
            <b style={{ fontSize: 14 }}>
              <L1AddressLabel
                address={cashOut.address}
                href={originAddressUrl(BASE_CHAIN_ID, cashOut.address)}
              />
            </b>
          </div>
        )}
        {!depositId && <small>{copy.keepOpen}</small>}
        {shown && (
          <span className="ww-pay__error">{errorMessage(new WalletError(shown.code))}</span>
        )}
        {cancellable && <small>{copy.cancelNote}</small>}
      </div>
      {depositId && cancellable && (
        <PrimaryGradientButton
          title={busy ? copy.cancelling : fmt(copy.cancel, { amount: usdc(view.unsold) })}
          buttonStyle="secondary"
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
