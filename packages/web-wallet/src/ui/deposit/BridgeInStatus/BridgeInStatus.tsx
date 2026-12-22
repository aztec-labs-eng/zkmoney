import type { ReactNode } from "react"
import { formatUnits } from "viem"
import {
  selectSipaDeposit,
  sipaSweepsReceived,
  type BridgeInRecord,
  bridgeInReturned,
  type DepositTokenOption,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { bridgeInNet } from "@obsidion/wallet-features/flows/deposit/arrivingNet"
import { useDeploymentInvestTokens } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { tokenFigure } from "../../parts/format"
import { assetFigure, coinFigure } from "@obsidion/wallet-features/format"
import { Link } from "react-router-dom"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { ChainIcon } from "../../parts/ChainIcon/ChainIcon"
import daiIcon from "../../../assets/deposit/dai.svg"
import { OriginTokenIcon } from "../../parts/CoinIcon/CoinIcon"
import { depositTokenIcon } from "../../parts/CoinIcon/coinIcons"
import {
  bridgeCredit,
  bridgeTokenLabel,
} from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import {
  bridgeInCoinFigure,
  bridgeInInvested,
  bridgeInLandingSymbol,
  bridgeInPhase,
} from "@obsidion/wallet-features/deposit/bridgeInView"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import copy from "@obsidion/wallet-features/deposit/BridgeInStatus/BridgeInStatus.copy"
import {
  RING_TOKEN_SIZE,
  RingStage,
  ringStageSheet,
  type RingStageBlock,
} from "../../parts/flow/RingStage/RingStage"
import { usePayeeName } from "../../../session/contacts"
import styles from "./BridgeInStatus.module.css"

/** The status sheet's spacing, for the card that shows it. */
export const bridgeInStatusSheet = ringStageSheet

/**
 * A sent bridge-in: bridging, arriving once filled on L1, arrived once its deposit address's sweeps
 * are claimed, or failed. The session's tracker, or the caller for a payment, follows the record.
 */
export function BridgeInStatus({
  record,
  coins,
  chainName,
  arriving,
  payee,
  fillMinutes,
  depositMinutes,
  onTryAgain,
  onClose,
}: {
  record: BridgeInRecord
  /** The offered coins, for the origin and landing icons. */
  coins: readonly DepositTokenOption[]
  chainName: string
  /** What reaches the private balance, where the deposit fee is known. */
  arriving?: string
  /** The tag a request payment goes to; the copy then names them, not the private balance. */
  payee?: string
  /** The quote's fill time; unknown, the time is left out. */
  fillMinutes?: number
  /** Minutes the Ethereum deposit takes after the fill. */
  depositMinutes?: number
  onTryAgain: () => void
  onClose: () => void
}) {
  const payeeShown = usePayeeName(payee)
  const session = useSession()
  const { sipaDeposits, page } = session
  // Every investing asset's L1 token, off the deployment the page booted with.
  const investTokens = useDeploymentInvestTokens(session)
  const deposit = useStore(sipaDeposits.view, (set) => selectSipaDeposit(set, record.recipient))
  const landed = sipaSweepsReceived(deposit)
  const phase = bridgeInPhase(record, landed)
  const invested = bridgeInInvested(record, investTokens)
  // What it credits, off the fee its deposit stores or its review quoted.
  const net = bridgeInNet(record, deposit)
  const label = (symbol: string) =>
    bridgeTokenLabel(page.config, "in", record.originChainId, symbol)
  const amount = coinFigure(
    BigInt(record.inputAmount),
    record.inputDecimals,
    record.symbol,
    label(record.symbol),
  )
  // Named as the coin it credits; the amount stays the landing's.
  const credit = bridgeCredit(
    coins,
    coins.find((c) => c.symbol === record.outputSymbol),
  )
  const figure =
    bridgeInCoinFigure(record) ??
    tokenFigure(
      formatUnits(BigInt(record.outputAmount), record.outputDecimals),
      credit?.coin.symbol ?? record.outputSymbol,
    )
  const landing =
    net !== undefined && net !== "unknown"
      ? assetFigure(net, record.outputDecimals, bridgeInLandingSymbol(record))
      : arriving ?? (credit?.approx ? fmt(sendCopy.arrived.approx, { amount: figure }) : figure)
  // Where it lands waits on the deployment's investing tokens, which the page boots with; once
  // their read fails, no place is named.
  const where = (investments: string, wallet: string, unplaced: string): ReactNode =>
    invested === undefined ? (
      <span className={styles.wordsWait} aria-busy="true" />
    ) : invested === null ? (
      unplaced
    ) : invested ? (
      investments
    ) : (
      wallet
    )

  // A refund of another token than the one sent names both.
  const returned = bridgeInReturned(record)
  const failedLine = fmt(
    record.status === "failed"
      ? copy.failed.notSent
      : record.status === "refunded"
      ? returned.other
        ? copy.failed.refundedAs
        : copy.failed.refunded
      : returned.other
      ? copy.failed.expiredAs
      : copy.failed.expired,
    {
      amount,
      returned: coinFigure(
        returned.amount,
        returned.decimals,
        returned.symbol,
        label(returned.symbol),
      ),
      chain: chainName,
    },
  )
  const blocks: RingStageBlock[] = [
    {
      key: "bridging",
      title: payeeShown
        ? fmt(copy.paying.title, { payee: payeeShown })
        : fmt(copy.bridging.title, { coin: label(record.symbol) }),
      line: payeeShown
        ? fmt(copy.paying.line, { amount, chain: chainName, payee: payeeShown })
        : where(
            fmt(copy.investments.line, { amount, chain: chainName }),
            fmt(copy.bridging.line, { amount, chain: chainName }),
            fmt(copy.unplaced.line, { amount, chain: chainName }),
          ),
      noteLines: [
        fillMinutes === undefined
          ? fmt(copy.bridging.confirming, { chain: chainName })
          : fmt(copy.bridging.confirmingAbout, { chain: chainName, minutes: fillMinutes }),
        copy.bridging.activity,
      ],
      noteTone: "pending",
    },
    {
      key: "arriving",
      chip: {
        text:
          depositMinutes === undefined
            ? sendCopy.arriving.chip
            : fmt(sendCopy.chipAbout, { chip: sendCopy.arriving.chip, minutes: depositMinutes }),
        tone: "live",
      },
      title: payeeShown
        ? fmt(sendCopy.paying.status, { payee: payeeShown })
        : where(copy.investments.arriving, sendCopy.arriving.title, copy.unplaced.arriving),
      // With no fee stored yet, it names what was sent until the next scan stores one.
      line:
        net === "unknown"
          ? fmt(copy.arriving.lineUnpriced, { amount })
          : fmt(copy.arriving.line, { amount, landing }),
      note: payeeShown ? fmt(sendCopy.paying.note, { payee: payeeShown }) : sendCopy.arriving.note,
      button: { label: sendCopy.arrived.close, onClick: onClose },
    },
    {
      key: "arrived",
      chip: {
        text: where(copy.investments.chip, sendCopy.arrived.chip, copy.unplaced.chip),
        tone: "done",
      },
      title: fmt(sendCopy.arrived.landedLine, { amount: landing }),
      line: where(copy.investments.arrived, sendCopy.arrived.line, copy.unplaced.arrived),
      // Linked only while shown; a hidden block only reserves space.
      note: fmtNodes(sendCopy.arrived.note, {
        activity:
          phase === "arrived" ? (
            <Link to="/activity" onClick={onClose}>
              {sendCopy.arrived.activity}
            </Link>
          ) : (
            sendCopy.arrived.activity
          ),
      }),
      button: { label: sendCopy.arrived.done, onClick: onClose },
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
          src={
            credit
              ? depositTokenIcon(credit.coin.symbol)
              : invested !== false
              ? depositTokenIcon(bridgeInLandingSymbol(record))
              : daiIcon
          }
          alt=""
          width={RING_TOKEN_SIZE}
          height={RING_TOKEN_SIZE}
        />
      }
      blocks={blocks}
    />
  )
}
