import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  swapWithdrawalAmounts,
  withdrawalOutput,
  withdrawalAmounts,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { chainTxUrl } from "../../lib/explorer"
import { fmt } from "../../lib/fmt"
import { useL1Links, whenLabel } from "../parts/detailRows"
import { shortAddr, tokenAmount, usdFigure } from "../parts/format"
import { ChainIcon } from "../parts/ChainIcon/ChainIcon"
import { L1AddressLabel } from "../parts/L1AddressLabel"
import { Modal } from "../parts/Modal"
import { DepositStatusValue } from "../parts/DepositStatusValue"
import { withdrawalStatus } from "../withdraw/WithdrawalDetailModal"
import { withdrawalReceiveAsset } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { withdrawalDestination } from "@obsidion/wallet-features/paylink/linkWithdrawal"
import { receiveAssetIcon } from "../withdraw/withdrawAssetIcons/withdrawAssetIcons"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import copy from "@obsidion/wallet-features/paylink/ClaimProgressModal/ClaimProgressModal.copy"

const SETTLED_TITLE: Partial<Record<WithdrawalRecord["phase"], string>> = copy.title

/** The cash-out has ended, so there is a receipt to open. */
export function hasClaimReceipt(record: Pick<WithdrawalRecord, "phase">): boolean {
  return SETTLED_TITLE[record.phase] !== undefined
}

/**
 * A visitor's ended cash-out: the receipt the page and the bell open, as a wallet withdrawal's detail
 * opens from its row. Nothing while it runs; the page carries it until then.
 */
export function ClaimProgressModal({
  record,
  memo,
  now,
  onClose,
}: {
  record: WithdrawalRecord
  /** Which day reads as today. */
  now: number
  /** The creator's note, off the link — the record does not carry it. */
  memo?: string
  onClose: () => void
}) {
  const { l1TxUrl, recipientUrl } = useL1Links()
  const title = SETTLED_TITLE[record.phase]
  if (!title) return null
  const status = withdrawalStatus(record)
  const swap = swapWithdrawalAmounts(record)
  const delivered = record.phase === "done"
  const recovered = record.phase === "recovered"
  // Only a finished swap delivered the output asset; every other settled phase holds or moved the
  // DAI the portal released, so that is the asset and amount those sheets name.
  const output = withdrawalOutput(record)
  const asset = withdrawalReceiveAsset(delivered && output ? output : "DAI")
  // A swap escrow holds the burn net of every pre-swap deduction (withdrawal relayer tip, FPC cut,
  // swap relayer tip); until those are all on the record there is no honest figure to show.
  const heldInEscrow =
    swap && !delivered && record.swapEscrow
      ? swap.feeKnown
        ? usdFigure(formatUnits(swap.swapInputAtomic, DEFAULT_DECIMALS))
        : "--"
      : undefined
  const received =
    delivered && swap?.estimate
      ? `${tokenAmount(swap.estimate.outDisplay)} ${asset.symbol}`
      : heldInEscrow ?? usdFigure(withdrawalAmounts(record).netDisplay)
  const destination = withdrawalDestination(record)
  const { bridgeOut } = destination
  // A delivered bridge-out's last tx is its fill, on the destination chain; every other one is on L1.
  const fillHash = delivered ? bridgeOut?.fillTxHash : undefined
  const txHash =
    fillHash ??
    (delivered
      ? record.swapExecuteTxHash ?? record.finalizeTxHash ?? record.l1TxHash
      : recovered
      ? record.recoveryTxHash ?? record.finalizeTxHash
      : record.finalizeTxHash)
  const txUrl =
    fillHash && bridgeOut
      ? chainTxUrl(bridgeOut.chainId, fillHash)
      : txHash
      ? l1TxUrl(txHash)
      : undefined
  const viewTx =
    fillHash && bridgeOut
      ? fmt(copy.viewOnChain, { chain: bridgeOut.chainName })
      : copy.viewOnEtherscan

  return (
    <Modal
      variant="bare"
      label={copy.label}
      className="ww-deposit-warning ww-fund"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-claim-progress__head">
        <Icon
          name={record.phase === "done" ? "check" : "alert-circle"}
          size={48}
          color={record.phase === "done" ? "var(--accent-green)" : "var(--accent-pink)"}
        />
        <GradientText size={22} weight={700}>
          {title}
        </GradientText>
      </div>
      <div className="ww-fund__fields">
        <div className="ww-deposit__facts">
          <div className="ww-deposit__fact">
            <span>{delivered ? copy.youReceived : recovered ? copy.recovered : copy.amount}</span>
            <b>{received}</b>
          </div>
          {memo && (
            <div className="ww-deposit__fact">
              <span>{copy.note}</span>
              <b>{memo}</b>
            </div>
          )}
          <div className="ww-deposit__fact">
            <span>{recovered ? copy.recoveredTo : copy.to}</span>
            <b>
              <L1AddressLabel address={destination.recipient} href={recipientUrl(destination)} />
            </b>
          </div>
          <div className="ww-deposit__fact">
            <span>{copy.token}</span>
            <b>
              <img src={receiveAssetIcon(asset.id)} alt="" width={16} height={16} />
              {asset.symbol}
            </b>
          </div>
          <div className="ww-deposit__fact">
            <span>{copy.network}</span>
            <b>
              {bridgeOut ? (
                <>
                  <ChainIcon chainId={bridgeOut.chainId} name={bridgeOut.chainName} size={16} />
                  {bridgeOut.chainName}
                </>
              ) : (
                <>
                  <img src={ethIcon} alt="" width={16} height={16} />
                  {chainsCopy.ethereum}
                </>
              )}
            </b>
          </div>
          <div className="ww-deposit__fact">
            <span>{copy.date}</span>
            <b>{whenLabel(record.endTime ?? record.startTime, now)}</b>
          </div>
          <div className="ww-deposit__fact">
            <span>{copy.txHash}</span>
            {txHash && txUrl ? (
              <b>
                <a href={txUrl} target="_blank" rel="noreferrer">
                  {viewTx} <Icon name="arrow-square-out" size={16} />
                </a>
              </b>
            ) : (
              <b>{txHash ? shortAddr(txHash) : "--"}</b>
            )}
          </div>
          <hr className="ww-divider" />
          <div className="ww-deposit__fact">
            <span>{copy.status}</span>
            <DepositStatusValue {...status} />
          </div>
        </div>
      </div>
    </Modal>
  )
}
