import type { ReactNode } from "react"
import { DepositFact } from "./screens/DepositFact"

/** The figures a move into or out of the private balance is confirmed from. */
export function MoveReview({
  to,
  toDetail,
  token,
  send,
  gas,
  speed,
  feeLabel,
  fee,
  feeInfo,
  totalLabel = "Total",
  total,
  network,
  note,
}: {
  to: ReactNode
  toDetail?: ReactNode
  token: ReactNode
  send: string
  /** A share that lands as ETH. */
  gas?: string
  speed?: ReactNode
  feeLabel: string
  fee: string
  /** An info button beside the fee's label. */
  feeInfo?: ReactNode
  totalLabel?: string
  total: string
  network: ReactNode
  note?: ReactNode
}) {
  return (
    <>
      <div className="ww-sheet__facts">
        <div className={`ww-sheet__fact${toDetail ? " ww-fresh__fact--tall" : ""}`}>
          <span>To</span>
          <b className="ww-fresh__to">
            {toDetail ? <span>{to}</span> : to}
            {toDetail && <small>{toDetail}</small>}
          </b>
        </div>
        <DepositFact label="Token">
          <b>{token}</b>
        </DepositFact>
        <DepositFact label="Send">
          <b>{send}</b>
        </DepositFact>
        {gas && (
          <DepositFact label="Arrives as gas">
            <b>{gas}</b>
          </DepositFact>
        )}
        {speed}
        <div className="ww-sheet__fact">
          <span>
            {feeLabel}
            {feeInfo}
          </span>
          <b>{fee}</b>
        </div>
        <hr className="ww-divider" />
        <DepositFact label={totalLabel}>
          <b>{total}</b>
        </DepositFact>
      </div>
      <div className="ww-deposit__input ww-sheet__fact">
        <span>Network</span>
        <b style={{ fontSize: 14 }}>{network}</b>
      </div>
      {note && <p className="ww-sheet__note">{note}</p>}
    </>
  )
}
