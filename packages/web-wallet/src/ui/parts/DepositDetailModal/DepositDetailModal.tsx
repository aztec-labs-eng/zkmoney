/**
 * Deposit detail — the SIPA-deposit counterpart of the activity TxDetail modal: source wallet over
 * a facts card (amounts, deposit address, and every on-chain leg). The exit it offers is the row's
 * own, handed back so the exit sheet keeps one owner. A registration deposit additionally names the
 * identity it claimed (`registrationTag`) and lists the tag's price apart from the fee.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  depositAmounts,
  fundingUnread,
  isNativeEth,
  neverCreditsL2,
  shownSipaPhase,
  type SIPADepositPhase,
  type BridgeInRecord,
  type SipaDeposit,
  settlementDecimals,
  settlementSymbol as settledSymbol,
  settlementToken,
} from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, type StatusBadgeStyle, Icon } from "@obsidion/web-ds"
import ethIcon from "../../../assets/deposit/ethereum.webp"
import { addDollars, bridgeFeeUsd } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { OriginTokenIcon } from "../CoinIcon/CoinIcon"
import { depositTokenIcon } from "../CoinIcon/coinIcons"
import { ChainIcon } from "../ChainIcon/ChainIcon"
import { Modal } from "../Modal"
import { unsweepableCopy } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import copy from "./DepositDetailModal.copy"
import { fmt } from "../../../lib/fmt"
import { DepositProcessingNotice } from "../../deposit/DepositProcessingNotice/DepositProcessingNotice"
import { useSipaProcessing } from "@obsidion/wallet-features/flows/deposit/useSipaProcessing"
import { PendingLimitsLink } from "../../limits/AboutLimitsSheet"
import { chainAddressUrl, chainTxUrl } from "../../../lib/explorer"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useL1Links, whenLabel } from "../detailRows"
import { tokenFigure, usdFigure } from "../format"
import { coinFigure } from "@obsidion/wallet-features/format"
import { L1AddressLabel } from "../L1AddressLabel"
import { Hops } from "../MoveReview/MoveReview"
import {
  depositGrossFigure,
  depositRowStatusLabel,
} from "@obsidion/wallet-features/flows/activity/activityRows"
import { depositAttribution, depositHeadline } from "../activityView"
import {
  bridgeInNet,
  depositNet,
  type ArrivingNet,
} from "@obsidion/wallet-features/flows/deposit/arrivingNet"
import { DepositFact } from "../DepositFact"
import { DepositHashFact } from "../DepositHashFact"
import { DepositStatusValue } from "../DepositStatusValue"
import { useRowTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { selectDepositFeeSplit } from "@obsidion/wallet-features/flows/deposit/depositFeeSplit"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"

/** The sheet's badge per phase; the word is `DEPOSIT_PHASE_COPY`'s. */
const PHASE_BADGE: Record<SIPADepositPhase, StatusBadgeStyle> = {
  resolved: "pending",
  funding: "pending",
  funded: "pending",
  broadcast: "pending",
  sweeping: "pending",
  pendingClaim: "pending",
  claimed: "awaitingClaim",
  recovered: "cancelled",
  recoverable: "failed",
  failed: "failed",
}

export function depositStatus(
  record: SipaDeposit,
  net?: ArrivingNet,
): {
  label: string
  badge: StatusBadgeStyle
} {
  return {
    label: depositRowStatusLabel(record, net) ?? DEPOSIT_PHASE_COPY[shownSipaPhase(record)].status,
    badge: PHASE_BADGE[record.phase],
  }
}

export function DepositDetailModal({
  session,
  record,
  unit,
  readsFills,
  registrationTag,
  bridgeIn,
  exit,
  notice,
  onBack,
  onClose,
}: {
  /** Full text of the notification that opened this detail. */
  notice?: string
  session: Parameters<typeof useSipaProcessing>[0] &
    Parameters<typeof useDepositTokens>[0] &
    Parameters<typeof useRowTxAmountCap>[0]
  record: SipaDeposit
  /** The symbol the deposit counts in, when it settles in an investing asset's token. */
  unit?: string
  /** Whether the profile reads deposits' funding for bridge fills. */
  readsFills: boolean
  /** Set when this SIPA registered a name: the detail names the registration identity. */
  registrationTag?: string
  /** The bridge-in that paid this deposit: the user sent on its origin chain, not on Ethereum. */
  bridgeIn?: {
    record: BridgeInRecord
    walletName?: string
    chainName?: string
    label?: string
  }
  /** The exit the row offers, if any. A sweep is an escape hatch, so it is not the gradient button. */
  exit?: { title: string; onStart: () => void; sweep?: boolean }
  /** Returns to the sheet that opened this one, such as an upgrade's. */
  onBack?: () => void
  onClose: () => void
}) {
  const { l1TxUrl, l1AddressUrl } = useL1Links()
  const depositTokens = useDepositTokens(session)
  const txAmountCap = useRowTxAmountCap(
    session,
    settlementToken(depositTokens, record.tokenAddress),
  )
  const rowDecimals = settlementDecimals(depositTokens, record.tokenAddress)
  // An investing asset's deposit reads in the asset's units to the last digit, a dollar coin's in
  // dollars.
  const figureOf = (display: string) => (unit ? `${display} ${unit}` : usdFigure(display))
  const amounts = depositAmounts(record, rowDecimals)
  // A deposit that never credits L2 was charged no fee and receives nothing.
  const showBreakdown = !neverCreditsL2(record.phase) && amounts.feeKnown && amounts.netAtomic > 0n
  // On its way, it reads as its Activity row does: off the fee stored, else the one quoted.
  const status = depositStatus(
    record,
    bridgeIn ? bridgeInNet(bridgeIn.record, record) : depositNet(record),
  )
  const { fundingTxHash } = depositAttribution(record, readsFills)
  const { title, address } = depositHeadline(record, readsFills)
  const unread = fundingUnread(record, readsFills)
  const sentFigure =
    amounts.grossAtomic > 0n ? depositGrossFigure(record, "full", rowDecimals, unit) : "--"
  // The sheet leads with what lands on L2; the gross the wallet was charged is the Sent row. A
  // deposit that never credits L2 has no net anyone is owed, so it leads with that gross instead.
  const headline =
    !neverCreditsL2(record.phase) && amounts.netAtomic > 0n
      ? figureOf(amounts.netDisplay)
      : sentFigure
  const funderUrl = address ? l1AddressUrl(address) : undefined
  const sipaUrl = l1AddressUrl(record.sipaAddress)
  // What the funder sent; a swept record's `tokenSymbol` is the credited token.
  const fundingSymbol = record.fundingTokenSymbol ?? record.tokenSymbol
  const { shown: processing, capacityKey } = useSipaProcessing(session, record.sipaAddress)
  const today = useStore(session.page.wallClock, localDay)
  const settlementSymbol = settledSymbol(depositTokens, record.tokenAddress, record.tokenSymbol)
  const bridged = bridgeIn?.record
  const bridgedFigure = (atomic: string) =>
    bridged && coinFigure(BigInt(atomic), bridged.inputDecimals, bridged.symbol, bridgeIn?.label)
  // Records saved before `feeUsd` came from dollar coins, whose quote rate prices them.
  const bridgedUsd =
    bridged &&
    bridgeFeeUsd(
      {
        fee: BigInt(bridged.fee),
        inputAmount: BigInt(bridged.inputAmount),
        outputAmount: BigInt(bridged.outputAmount),
        feeUsd: bridged.feeUsd,
      },
      bridged.outputDecimals,
    )
  const split = showBreakdown ? selectDepositFeeSplit(record, registrationTag) : undefined
  const figure = (atomic: bigint) => formatUnits(atomic, rowDecimals ?? DEFAULT_DECIMALS)
  // A registration's tag price came out of the deposit's fee; the sheet lists it on its own line.
  const tagFigure = split && split.tagPrice > 0n ? usdFigure(figure(split.tagPrice)) : undefined
  // One fee in dollars: the bridge's and the deposit's, whichever are known. The settlement coin
  // is a dollar coin.
  const feeParts = [bridgedUsd, split && figure(split.fee)].filter(
    (part): part is string => part !== undefined,
  )
  const fee = feeParts.length > 0 ? feeParts.reduce(addDollars) : undefined
  const sentSymbol = bridged?.symbol ?? fundingSymbol
  // What it lands as: the bridge's output, else what the deposit settles in.
  const landedSymbol = bridged?.outputSymbol ?? settlementSymbol
  const coinIcon = (symbol: string) => {
    const listed = depositTokens?.options.find((t) => t.symbol === symbol)
    return listed && <img src={depositTokenIcon(listed.symbol)} alt="" width={16} height={16} />
  }
  const sentHop = {
    label: bridgeIn?.label ?? sentSymbol,
    icon: bridged ? (
      <OriginTokenIcon symbol={bridged.symbol} coins={depositTokens?.options ?? []} size={16} />
    ) : (
      coinIcon(sentSymbol)
    ),
  }

  return (
    <Modal
      variant="create"
      label={registrationTag ? "Registration deposit details" : "Deposit details"}
      className="ww-sheet ww-sheet--detail"
      onBack={onBack}
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="wallet" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {headline}
        </GradientText>
        <small>{whenLabel(record.endTime ?? record.startTime, today)}</small>
      </div>

      {notice && <p className="ww-txd__notice">{notice}</p>}
      {processing && (
        <DepositProcessingNotice
          sipaAddress={record.sipaAddress}
          state={processing}
          symbol={settlementSymbol}
          help={(detail) => (
            <PendingLimitsLink
              sipaAddress={record.sipaAddress}
              capacityKey={capacityKey}
              settlementSymbol={settlementSymbol}
              detail={detail}
            />
          )}
        />
      )}

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...status} />
        </DepositFact>
        {registrationTag && (
          <DepositFact label="Name">
            <b>{registrationTag}.zk.money</b>
          </DepositFact>
        )}
        {/* A direct migration deposit has no funder: the upgrade made it. */}
        {bridged ? (
          <DepositFact label={copy.from}>
            <b>
              <L1AddressLabel
                address={bridged.depositor}
                name={bridgeIn.walletName || undefined}
                href={chainAddressUrl(bridged.originChainId, bridged.depositor)}
              />
            </b>
          </DepositFact>
        ) : (
          !record.direct && (
            <DepositFact label={copy.from}>
              <b>
                {address ? (
                  <L1AddressLabel address={address} name={title || undefined} href={funderUrl} />
                ) : (
                  title || "--"
                )}
              </b>
            </DepositFact>
          )
        )}
        {bridged?.originTxHash ? (
          <DepositHashFact
            label={
              bridgeIn?.chainName ? fmt(copy.originTx, { chain: bridgeIn.chainName }) : copy.txHash
            }
            hash={bridged.originTxHash}
            url={chainTxUrl(bridged.originChainId, bridged.originTxHash)}
          />
        ) : fundingTxHash ? (
          <DepositHashFact label={copy.txHash} hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
        ) : (
          <DepositFact label={copy.txHash}>
            <b>--</b>
          </DepositFact>
        )}
        <DepositFact label="Token">
          <b>
            <Hops
              hops={
                landedSymbol === sentSymbol
                  ? [sentHop]
                  : [sentHop, { label: landedSymbol, icon: coinIcon(landedSymbol) }]
              }
            />
          </b>
        </DepositFact>
        <DepositFact label="Network">
          <b>
            {bridged ? (
              <>
                <ChainIcon
                  chainId={bridged.originChainId}
                  name={bridgeIn?.chainName ?? ""}
                  size={16}
                />
                {bridgeIn?.chainName ?? "--"}
              </>
            ) : unread ? (
              "--"
            ) : (
              <>
                <img src={ethIcon} alt="" width={16} height={16} />
                {copy.ethereum}
              </>
            )}
          </b>
        </DepositFact>
        <DepositFact label="Sent">
          <b>{bridged ? bridgedFigure(bridged.inputAmount) : sentFigure}</b>
        </DepositFact>
        {tagFigure && (
          <DepositFact label={copy.tagPrice}>
            <b data-testid="deposit-detail-tag-price">-{tagFigure}</b>
          </DepositFact>
        )}
        {fee !== undefined && (
          <DepositFact label="Fee">
            <b data-testid="deposit-detail-fee">-{figureOf(fee)}</b>
          </DepositFact>
        )}
        {/* A direct migration deposit has no deposit address: its key holds nothing on L1. */}
        {!record.direct && (
          <DepositHashFact label="Deposit address" hash={record.sipaAddress} url={sipaUrl} />
        )}
        {bridged?.fillTxHash && (
          <DepositHashFact
            label={copy.bridgeTx}
            hash={bridged.fillTxHash}
            url={l1TxUrl(bridged.fillTxHash)}
          />
        )}
        {record.sweepTxHash && !record.direct && (
          <DepositHashFact
            label={copy.sweepTx}
            hash={record.sweepTxHash}
            url={l1TxUrl(record.sweepTxHash)}
          />
        )}
        {record.recoveryTxHash && (
          <DepositHashFact
            label={copy.recoveryTx}
            hash={record.recoveryTxHash}
            url={l1TxUrl(record.recoveryTxHash)}
          />
        )}
        {showBreakdown && (
          <>
            <hr className="ww-divider" />
            <DepositFact label="Received">
              <b data-testid="deposit-detail-received">
                {unit
                  ? figureOf(amounts.netDisplay)
                  : tokenFigure(amounts.netDisplay, settlementSymbol)}
              </b>
            </DepositFact>
          </>
        )}
      </div>

      {record.phase === "recoverable" && (
        <p className="ww-sheet__note">
          {unsweepableCopy(record, {
            amounts,
            nativeEth: isNativeEth(record.tokenAddress),
            txAmountCap,
            ...(unit && rowDecimals !== undefined
              ? { asset: { unit, decimals: rowDecimals } }
              : {}),
          })}
        </p>
      )}
      {exit && (
        <PrimaryGradientButton
          title={exit.title}
          buttonStyle={exit.sweep ? "secondary" : undefined}
          onClick={exit.onStart}
        />
      )}
    </Modal>
  )
}
