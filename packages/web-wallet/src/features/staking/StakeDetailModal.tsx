import { withdrawalAmounts, type WithdrawalRecord } from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import daiIcon from "../../assets/deposit/dai.svg"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../../ui/detailRows"
import { usdAtomic } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { DepositHashFact } from "../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../ui/screens/DepositStatusValue"
import { withdrawalStatus } from "../../ui/screens/WithdrawalDetailModal"
import { TabLine } from "../operations/TabLine"
import { formatAztec } from "./stakingFormat"

/** A stake's burn, laid out like every other transaction: what left, its fees, and the AZTEC it staked. */
export function StakeDetailModal({
  record,
  notice,
  onCheckAgain,
  exit,
  onClose,
}: {
  record: WithdrawalRecord & { stakeMove: NonNullable<WithdrawalRecord["stakeMove"]> }
  notice?: string
  onCheckAgain?: () => void
  exit?: { title: string; onStart: () => void }
  onClose: () => void
}) {
  const config = getConfig()
  const amounts = withdrawalAmounts(record)
  const stake = record.stakeMove
  const fee = amounts.feeKnown ? amounts.feeAtomic + BigInt(stake.relayerTip) : undefined
  const status =
    record.phase === "done"
      ? { label: "Completed", badge: "paid" as const }
      : withdrawalStatus(record)
  const unpaid = record.phase === "failed" || record.phase === "recovered"
  return (
    <Modal
      variant="create"
      label="Stake details"
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="earn" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          -{usdAtomic(amounts.grossAtomic)}
        </GradientText>
        <small>Stake · {whenLabel(record.endTime ?? record.startTime)}</small>
      </div>

      {notice && <p className="ww-txd__notice">{notice}</p>}

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...status} />
        </DepositFact>
        <DepositFact label="From">
          <b>Main Account</b>
        </DepositFact>
        {record.l2TxHash ? (
          <DepositHashFact
            label="Tx hash"
            hash={record.l2TxHash}
            url={l2TxUrl(config.network, config.nodeUrl, record.l2TxHash)}
          />
        ) : (
          <DepositFact label="Tx hash">
            <b>--</b>
          </DepositFact>
        )}
        <DepositFact label="Token">
          <b>
            <img src={daiIcon} alt="" width={16} height={16} />
            {record.tokenSymbol}
          </b>
        </DepositFact>
        <DepositFact label="Network">
          <b>
            <img src={ethIcon} alt="" width={16} height={16} />
            Ethereum (ERC20)
          </b>
        </DepositFact>
        <DepositFact label="Sent">
          <b>{usdAtomic(amounts.grossAtomic)}</b>
        </DepositFact>
        {fee !== undefined && !unpaid && (
          <DepositFact label="Fee">
            <b>{usdAtomic(fee)}</b>
          </DepositFact>
        )}
        <DepositHashFact label="Escrow" hash={stake.escrow} url={l1AddressUrl(stake.escrow)} />
        {record.finalizeTxHash && (
          <DepositHashFact
            label="Release tx"
            hash={record.finalizeTxHash}
            url={l1TxUrl(record.finalizeTxHash)}
          />
        )}
        {record.swapExecuteTxHash && (
          <DepositHashFact
            label="Stake tx"
            hash={record.swapExecuteTxHash}
            url={l1TxUrl(record.swapExecuteTxHash)}
          />
        )}
        {record.recoveryTxHash && (
          <DepositHashFact
            label="Recovery tx"
            hash={record.recoveryTxHash}
            url={l1TxUrl(record.recoveryTxHash)}
          />
        )}
        {stake.quotedAssets && !unpaid && (
          <>
            <hr className="ww-divider" />
            <DepositFact label="Received">
              <b>≈ {formatAztec(BigInt(stake.quotedAssets))} staked</b>
            </DepositFact>
          </>
        )}
      </div>

      <TabLine operationId={record.operationId} />
      {onCheckAgain && (
        <PrimaryGradientButton
          title="Check again"
          buttonStyle={exit ? "dark" : undefined}
          onClick={onCheckAgain}
        />
      )}
      {exit && <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />}
    </Modal>
  )
}
