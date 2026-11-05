import type { ReactNode } from "react"
import { depositAmounts, type SipaDeposit } from "@obsidion/front-core"
import { GradientText, Icon } from "@obsidion/web-ds"
import { CornerButton } from "../../ui/flow/CornerButton/CornerButton"
import { Modal } from "../../ui/Modal"
import { shortL1Addr, tokenFigure } from "../../ui/format"
import { fmt } from "../../lib/fmt"
import {
  settlementDecimals,
  settlementSymbol as settledSymbol,
  useDepositTokens,
} from "../sipa/loadDepositFacts"
import { WaitingBlock } from "../../ui/WaitingBlock"
import copy from "./sendFromWallet.copy"

/**
 * A deposit this wallet just sent on Ethereum, from the broadcast until it is in the private
 * balance: waiting while the transfer confirms, then on its way. A deposit that cannot credit is
 * not shown here.
 */
export function DepositSentSheet({
  record,
  network,
  minutes,
  crumb,
  onClose,
}: {
  record: SipaDeposit
  network: string
  /** How long the sweep and claim take, where known. */
  minutes?: number
  crumb?: (locked: boolean) => ReactNode
  onClose: () => void
}) {
  const depositTokens = useDepositTokens()
  const amounts = depositAmounts(record, settlementDecimals(depositTokens, record.tokenAddress))
  const coin = record.fundingTokenSymbol ?? record.tokenSymbol
  const settlement = settledSymbol(depositTokens, record.tokenAddress, record.tokenSymbol)
  const sent = tokenFigure(amounts.grossDisplay, coin)
  const net = tokenFigure(amounts.netDisplay, settlement)
  const arriving = !amounts.feeKnown
    ? undefined
    : coin === settlement
    ? net
    : fmt(copy.arrived.approx, { amount: net })
  const waiting = record.phase === "resolved" || record.phase === "funding"
  const landed = record.phase === "claimed"

  return (
    <Modal
      variant="bare"
      label={copy.title}
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" label={copy.arrived.close} onClick={onClose} />
      </div>
      {waiting && crumb?.(true)}
      <div className="ww-deposit-sheet__head">
        {!waiting && <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />}
        <GradientText size={24} weight={700}>
          {waiting
            ? fmt(copy.waiting.title, { coin })
            : fmt(copy.arrived.sentTitle, { amount: sent })}
        </GradientText>
        {waiting && record.walletAddress && (
          <p className="ww-deposit-sheet__sub--sm">
            {fmt(copy.from, {
              wallet: record.walletName ?? copy.walletFallback,
              address: shortL1Addr(record.walletAddress),
            })}
          </p>
        )}
        <p>
          {waiting
            ? fmt(copy.waiting.body, { route: network })
            : minutes
            ? fmt(copy.arrived.bodyMinutes, { network, minutes })
            : fmt(copy.arrived.body, { network })}
        </p>
      </div>
      {waiting ? (
        <WaitingBlock
          title={copy.waiting.confirming}
          line={fmt(copy.waiting.left, { amount: sent, place: copy.waiting.yourWallet })}
          checking={false}
          card
        />
      ) : (
        <>
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--spotted">
            <span
              className={`ww-deposit-sheet__dot${landed ? "" : " ww-deposit-sheet__dot--pulse"}`}
            />
            <span className="ww-deposit-sheet__status-text">
              <b>{landed ? copy.arrived.landed : copy.arrived.status}</b>
              <span>
                {landed
                  ? fmt(copy.arrived.landedLine, { amount: arriving ?? sent })
                  : [
                      fmt(copy.arrived.sent, { amount: sent }),
                      arriving && fmt(copy.arrived.arriving, { amount: arriving }),
                      minutes && fmt(copy.eta, { minutes }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
              </span>
            </span>
          </div>
          <div className="ww-deposit-sheet__foot">
            {!landed && <p className="ww-deposit-sheet__note">{copy.arrived.note}</p>}
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
              onClick={onClose}
            >
              {copy.arrived.close}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
