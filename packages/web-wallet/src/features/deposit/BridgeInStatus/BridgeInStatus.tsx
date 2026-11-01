import { useState } from "react"
import { formatUnits } from "viem"
import { useStore, type BridgeInRecord } from "@obsidion/front-core"
import { GradientText, Icon } from "@obsidion/web-ds"
import { shortL1Addr, tokenFigure } from "../../../ui/format"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../platform/session"
import { WaitingBlock } from "../WaitingBlock"
import copy from "../sendFromWallet.copy"

/** A bridge-in's figures: the origin token's, and the L1 coin it lands as. */
export interface BridgeInUnits {
  inDecimals: number
  outDecimals: number
  outSymbol: string
}

/** The units a record was sent in, where it names them; `fallback` for the rest. */
export const bridgeInUnits = (record: BridgeInRecord, fallback: BridgeInUnits): BridgeInUnits => ({
  inDecimals: record.inputDecimals ?? fallback.inDecimals,
  outDecimals: record.outputDecimals ?? fallback.outDecimals,
  outSymbol: record.outputSymbol ?? fallback.outSymbol,
})

/** Who reads a sent bridge-in's status: when they last did, and a read on demand. */
export interface BridgeInWatch {
  lastReadAt?: number
  checking: boolean
  check: () => void
}

/**
 * A sent bridge-in as its watcher last read it: bridging, filled, back on the origin chain, or
 * never sent. The session's tracker watches unless `watch` says otherwise.
 */
export function BridgeInStatus({
  record,
  units,
  walletName,
  chainName,
  l1ChainName,
  minutes,
  arriving,
  payee,
  watch,
  onTryAgain,
  onClose,
}: {
  record: BridgeInRecord
  units: BridgeInUnits
  walletName: string
  chainName: string
  l1ChainName: string
  minutes?: number
  /** What reaches the private balance, where the deposit fee is known. */
  arriving?: string
  /** The tag a request payment goes to; the copy then names them, not the private balance. */
  payee?: string
  watch?: BridgeInWatch
  onTryAgain: () => void
  onClose: () => void
}) {
  const session = useSession()
  const trackedAt = useStore(session.bridgeIns.checkedAt, (reads) =>
    reads.get(record.originTxHash.toLowerCase()),
  )
  const [waking, setWaking] = useState(false)
  const { lastReadAt, checking, check } = watch ?? {
    lastReadAt: trackedAt,
    checking: waking,
    check: () => {
      setWaking(true)
      void session.wake(session.tasks.bridgeInTracker).finally(() => setWaking(false))
    },
  }
  const inFigure = (atomic: bigint) =>
    tokenFigure(formatUnits(atomic, units.inDecimals), record.symbol)
  const outFigure = (atomic: bigint) =>
    tokenFigure(formatUnits(atomic, units.outDecimals), units.outSymbol)
  const notSent = record.status === "failed"
  const route = fmt(copy.waiting.route, { from: chainName, to: l1ChainName })
  return (
    <>
      <div className="ww-deposit-sheet__head">
        {record.status === "filled" ? (
          <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />
        ) : (
          record.status !== "pending" && (
            <Icon name="x" size={44} color="var(--accent-pink)" strokeWidth={2.5} />
          )
        )}
        <GradientText size={24} weight={700}>
          {record.status === "pending"
            ? payee
              ? fmt(copy.paying.title, { payee })
              : fmt(copy.waiting.title, { coin: record.symbol })
            : record.status === "filled"
            ? fmt(copy.arrived.bridgedTitle, { amount: outFigure(BigInt(record.outputAmount)) })
            : notSent
            ? copy.failed.notSentTitle
            : copy.failed.title}
        </GradientText>
        {record.status === "pending" && (
          <p className="ww-deposit-sheet__sub--sm">
            {fmt(copy.from, { wallet: walletName, address: shortL1Addr(record.depositor) })}
          </p>
        )}
        {!notSent && (
          <p>
            {record.status === "pending"
              ? payee
                ? fmt(copy.paying.body, { route, payee })
                : fmt(copy.waiting.bridgeBody, { route })
              : record.status === "filled"
              ? payee
                ? minutes
                  ? fmt(copy.paying.arrivedBodyMinutes, { network: l1ChainName, minutes, payee })
                  : fmt(copy.paying.arrivedBody, { network: l1ChainName, payee })
                : minutes
                ? fmt(copy.arrived.bodyMinutes, { network: l1ChainName, minutes })
                : fmt(copy.arrived.body, { network: l1ChainName })
              : fmt(record.status === "refunded" ? copy.failed.refunded : copy.failed.expired, {
                  amount: inFigure(BigInt(record.inputAmount)),
                  network: chainName,
                })}
          </p>
        )}
      </div>
      {record.status === "pending" ? (
        <WaitingBlock
          title={copy.waiting.bridging}
          line={fmt(copy.waiting.bridgeLeft, {
            amount: inFigure(BigInt(record.inputAmount)),
            place: chainName,
            network: l1ChainName,
          })}
          lastReadAt={lastReadAt}
          card
          checking={checking}
          onCheck={check}
        />
      ) : record.status === "filled" ? (
        <>
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--spotted">
            <span className="ww-deposit-sheet__dot ww-deposit-sheet__dot--pulse" />
            <span className="ww-deposit-sheet__status-text">
              <b>{payee ? fmt(copy.paying.status, { payee }) : copy.arrived.status}</b>
              <span>
                {[
                  fmt(copy.arrived.sent, { amount: outFigure(BigInt(record.outputAmount)) }),
                  arriving &&
                    fmt(copy.arrived.arriving, {
                      amount: fmt(copy.arrived.approx, { amount: arriving }),
                    }),
                  minutes && fmt(copy.eta, { minutes }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </div>
          <div className="ww-deposit-sheet__foot">
            <p className="ww-deposit-sheet__note">
              {payee ? fmt(copy.paying.note, { payee }) : copy.arrived.note}
            </p>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
              onClick={onClose}
            >
              {copy.arrived.close}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--held">
            <span className="ww-deposit-sheet__dot" />
            <span className="ww-deposit-sheet__status-text">
              <b>{copy.failed.happened}</b>
              <span>
                {notSent
                  ? fmt(copy.failed.notSent, { amount: inFigure(BigInt(record.inputAmount)) })
                  : copy.failed.timedOut}
              </span>
            </span>
          </div>
          <div className="ww-deposit-sheet__foot">
            <p className="ww-deposit-sheet__note">
              {fmt(payee ? copy.paying.retryNote : copy.failed.retryNote, {
                network: l1ChainName,
              })}
            </p>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
              onClick={onTryAgain}
            >
              {copy.failed.retry}
            </button>
          </div>
        </>
      )}
    </>
  )
}
