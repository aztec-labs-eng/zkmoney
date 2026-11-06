import { formatUnits } from "viem"
import {
  selectSipaDeposit,
  sipaSweepsReceived,
  useStore,
  type BridgeInRecord,
} from "@obsidion/front-core"
import { tokenFigure } from "../../../ui/format"
import { coinFigure } from "../../../ui/coinDecimals"
import { Link } from "react-router-dom"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { ChainIcon } from "../../../ui/ChainIcon"
import daiIcon from "../../../assets/deposit/dai.svg"
import { OriginTokenIcon } from "../DepositAddressSheet/DepositAddressSheet"
import type { DepositTokenOption } from "../../sipa/loadDepositFacts"
import sendCopy from "../sendFromWallet.copy"
import copy from "./BridgeInStatus.copy"
import {
  RING_TOKEN_SIZE,
  RingStage,
  ringStageSheet,
  type RingPhase,
  type RingStageBlock,
} from "../../../ui/flow/RingStage/RingStage"

/** The status sheet's spacing, for the card that shows it. */
export const bridgeInStatusSheet = ringStageSheet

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

/**
 * A sent bridge-in: bridging, arriving once filled on L1, arrived once its deposit address's sweeps
 * are claimed, or failed. The session's tracker, or the caller for a payment, follows the record.
 */
export function BridgeInStatus({
  record,
  units,
  coins,
  chainName,
  l1ChainName,
  arriving,
  payee,
  fillMinutes,
  depositMinutes,
  landed: seededLanded,
  onTryAgain,
  onClose,
}: {
  record: BridgeInRecord
  units: BridgeInUnits
  /** The offered coins, for the origin and landing icons. */
  coins: readonly DepositTokenOption[]
  chainName: string
  l1ChainName: string
  /** What reaches the private balance, where the deposit fee is known. */
  arriving?: string
  /** The tag a request payment goes to; the copy then names them, not the private balance. */
  payee?: string
  /** The quote's fill time; unknown, the time is left out. */
  fillMinutes?: number
  /** Minutes the Ethereum deposit takes after the fill. */
  depositMinutes?: number
  /** The seeded claim state, in place of the deposit store's: dev mocks only. */
  landed?: boolean
  onTryAgain: () => void
  onClose: () => void
}) {
  const claimed = useStore(useSession().sipaDeposits.view, (set) =>
    sipaSweepsReceived(selectSipaDeposit(set, record.recipient)),
  )
  const landed = seededLanded ?? claimed
  const phase: RingPhase =
    record.status === "pending"
      ? "bridging"
      : record.status === "filled"
      ? landed
        ? "arrived"
        : "arriving"
      : "failed"
  const amount = coinFigure(
    formatUnits(BigInt(record.inputAmount), units.inDecimals),
    record.symbol,
  )
  const landing =
    arriving ??
    tokenFigure(formatUnits(BigInt(record.outputAmount), units.outDecimals), units.outSymbol)

  const failedLine = fmt(
    record.status === "failed"
      ? copy.failed.notSent
      : record.status === "refunded"
      ? copy.failed.refunded
      : copy.failed.expired,
    { amount, chain: chainName },
  )
  const blocks: RingStageBlock[] = [
    {
      key: "bridging",
      title: payee
        ? fmt(copy.paying.title, { payee })
        : fmt(copy.bridging.title, { coin: record.symbol }),
      line: payee
        ? fmt(copy.paying.line, { amount, chain: chainName, payee })
        : fmt(copy.bridging.line, { amount, chain: chainName }),
      subline: fillMinutes === undefined ? undefined : fmt(copy.about, { minutes: fillMinutes }),
      note: fmt(copy.bridging.note, { coin: record.symbol, network: l1ChainName }),
      noteTone: "warning",
    },
    {
      key: "arriving",
      chip: {
        text:
          depositMinutes === undefined
            ? copy.arriving.chip
            : fmt(copy.chipAbout, { chip: copy.arriving.chip, minutes: depositMinutes }),
        tone: "live",
      },
      title: payee ? fmt(copy.paying.status, { payee }) : copy.arriving.title,
      line: fmt(copy.arriving.line, { amount, network: l1ChainName, landing }),
      note: payee ? fmt(copy.paying.note, { payee }) : copy.arriving.note,
      button: { label: sendCopy.arrived.close, onClick: onClose },
    },
    {
      key: "arrived",
      chip: { text: copy.arrived.chip, tone: "done" },
      title: fmt(sendCopy.arrived.landedLine, { amount: landing }),
      line: copy.arrived.line,
      // Linked only while shown; a hidden block only reserves space.
      note: fmtNodes(copy.arrived.note, {
        activity:
          phase === "arrived" ? (
            <Link to="/activity" onClick={onClose}>
              {copy.arrived.activity}
            </Link>
          ) : (
            copy.arrived.activity
          ),
      }),
      button: { label: copy.arrived.done, onClick: onClose },
    },
    {
      key: "failed",
      title: sendCopy.failed.title,
      line: failedLine,
      button: { label: sendCopy.failed.retry, onClick: onTryAgain },
    },
  ]

  return (
    <RingStage
      active={phase}
      ring={phase}
      front={<OriginTokenIcon symbol={record.symbol} coins={coins} size={RING_TOKEN_SIZE} />}
      back={<ChainIcon chainId={record.originChainId} name={chainName} size={RING_TOKEN_SIZE} />}
      landing={
        <img
          src={coins.find((c) => c.symbol === units.outSymbol)?.icon ?? daiIcon}
          alt=""
          width={RING_TOKEN_SIZE}
          height={RING_TOKEN_SIZE}
        />
      }
      blocks={blocks}
    />
  )
}
