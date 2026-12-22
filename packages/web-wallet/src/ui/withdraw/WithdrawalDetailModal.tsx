import {
  swapWithdrawalAmounts,
  withdrawalOutput,
  withdrawalAmounts,
  type BackupFee,
  type FundingRecovery,
  type WithdrawalRecord,
  withdrawalWait,
} from "@obsidion/front-core"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  STATUS_STYLE,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useSession } from "../../session/session"
import { ChainIcon } from "../parts/ChainIcon/ChainIcon"
import backupFunding from "@obsidion/wallet-features/withdraw/backupFunding.copy"
import { migrationAmounts } from "@obsidion/front-core"
import { waitingNote } from "@obsidion/wallet-features/withdraw/waitingNote"
import {
  WITHDRAWAL_RECEIVE_ASSETS,
  withdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { receiveAssetIcon } from "./withdrawAssetIcons/withdrawAssetIcons"
import { bridgeTokenLabel } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { l2TxUrl, originAddressUrl } from "../../lib/explorer"
import rowCopy from "../parts/ActivityRow.copy"
import { l1Links, whenLabel } from "../parts/detailRows"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalDetailModal.copy"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { fmt } from "../../lib/fmt"
import { assetFigure } from "@obsidion/wallet-features/format"
import { tokenAmount, usdFigure } from "../parts/format"
import { L1AddressLabel } from "../parts/L1AddressLabel"
import { Modal } from "../parts/Modal"
import { DepositFact } from "../parts/DepositFact"
import { Hops } from "../parts/MoveReview/MoveReview"
import { DepositHashFact } from "../parts/DepositHashFact"
import { DepositStatusValue } from "../parts/DepositStatusValue"
import { backupFeeStatus, backupFundingTitle, backupHold, backupNote } from "../parts/backupFee"

const PHASE_BADGE: Record<WithdrawalRecord["phase"], StatusBadgeStyle> = {
  submitting: "pending",
  l2_mined: "pending",
  awaiting_proven: "pending",
  finalizing_l1: "pending",
  swapping: "pending",
  bridging: "pending",
  recoverable: "failed",
  recovered: "cancelled",
  done: "awaitingClaim",
  failed: "failed",
}

const RELEASING_PHASES: ReadonlySet<WithdrawalRecord["phase"]> = new Set([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

export function withdrawalStatus(
  record: Pick<
    WithdrawalRecord,
    "phase" | "l2TxHash" | "finalizeTxHash" | "swapExecuteTxHash" | "recoveryTxHash" | "bridgeOut"
  >,
): {
  label: string
  badge: StatusBadgeStyle
} {
  const status = {
    label: WITHDRAWAL_PHASE_COPY[record.phase].status,
    badge: PHASE_BADGE[record.phase],
  }
  if (record.phase === "submitting" && !record.l2TxHash) {
    return { ...status, label: WITHDRAWAL_PHASE_COPY.submitting.proving ?? status.label }
  }
  if (record.phase === "finalizing_l1" && record.finalizeTxHash) {
    return { ...status, label: copy.waiting.finalization }
  }
  if (record.bridgeOut && RELEASING_PHASES.has(record.phase)) {
    return { ...status, label: fmt(copy.releasingTo, { chain: record.bridgeOut.chainName }) }
  }
  if (record.phase === "swapping" && record.swapExecuteTxHash) {
    return { ...status, label: copy.waiting.swap }
  }
  if (record.phase === "recoverable" && record.recoveryTxHash) {
    return { ...status, label: copy.waiting.recovery, badge: "pending" }
  }
  return status
}

export function withdrawalHeroAmount(
  record: Pick<WithdrawalRecord, "amount" | "rawAmount" | "tokenDecimals">,
  cost?: bigint,
  unit?: string,
): string {
  if (unit) {
    const atomic = cost ?? withdrawalAmounts(record).grossAtomic
    return `-${assetFigure(atomic, record.tokenDecimals, unit)}`
  }
  return `-${usdFigure(
    cost === undefined ? record.amount : formatUnits(cost, record.tokenDecimals),
  )}`
}

export function WithdrawalDetailModal({
  record,
  now,
  intent = record.intent,
  amount,
  unit,
  fee,
  added,
  running,
  onCheckAgain,
  exit,
  recovery,
  onOpenPasskeys,
  notice,
  onClose,
}: {
  notice?: string
  record: WithdrawalRecord
  now: number
  intent?: WithdrawalRecord["intent"]
  amount: string
  unit?: string
  fee?: BackupFee
  added?: true
  running?: true
  onCheckAgain?: () => void
  exit?: { title: string; onStart: () => void }
  recovery?: FundingRecovery
  onOpenPasskeys?: () => void
  onClose: () => void
}) {
  const { config, demo, wallClock } = useSession().page
  const today = useStore(wallClock, localDay)
  const { l1TxUrl, l1AddressUrl } = l1Links({ config, demo })
  const registration = intent === "registration"
  const backup = intent === "backup"
  const dollars = (atomic: bigint) => usdFigure(formatUnits(atomic, record.tokenDecimals))
  const note = recovery
    ? backupFunding.recovery.line[recovery.state]
    : backup
    ? backupNote({ record, fee, added, running, exit: !!exit })
    : waitingNote(record, withdrawalWait(record, now))
  const backupLabel = backup ? backupFeeStatus({ record, added, running, recovery }) : undefined
  const held = fee && backupHold(fee, record.tokenDecimals)
  const deposited = recovery?.deposited
  const recoveryTx = recovery?.recoveryTxHash
  const amounts = withdrawalAmounts(record)
  const swap = swapWithdrawalAmounts(record)
  const output = withdrawalOutput(record)
  const swapOption = output ? withdrawalReceiveAsset(output) : undefined
  const burnedSymbol = unit ?? displayTokenSymbol(record.tokenSymbol)
  const coins = (atomic: bigint, display: string) =>
    unit
      ? assetFigure(atomic, record.tokenDecimals, unit)
      : `${tokenAmount(display)} ${burnedSymbol}`
  const tokenOption = swapOption ?? WITHDRAWAL_RECEIVE_ASSETS.find((o) => o.symbol === burnedSymbol)
  const receivedSymbol = tokenOption?.symbol ?? burnedSymbol
  const landedLabel = (symbol: string) =>
    bridgeTokenLabel(config, "out", record.bridgeOut?.chainId, symbol)
  const burned = WITHDRAWAL_RECEIVE_ASSETS.find((o) => o.symbol === burnedSymbol)
  const burnedIcon = burned && receiveAssetIcon(burned.id)
  const burnedHop = {
    label: burnedSymbol,
    icon: burnedIcon && <img src={burnedIcon} alt="" width={16} height={16} />,
  }
  const unpaid = record.phase === "failed" || record.phase === "recovered"
  const migration = intent === "migration" ? migrationAmounts(record) : undefined
  const showBreakdown =
    !swap &&
    intent !== "migration" &&
    intent !== "registration" &&
    amounts.feeKnown &&
    amounts.netAtomic > 0n &&
    !unpaid
  const showMigration = migration && migration.netAtomic > 0n && !unpaid
  const showSwapFee = swap && swap.feeKnown && swap.swapInputAtomic > 0n && !unpaid
  const estimate = !unpaid ? swap?.estimate : undefined
  const { bridgeOut } = record
  const recipientLabel = record.phase === "done" ? copy.recipientReceived : copy.recipientReceives
  const recipientUrl = bridgeOut
    ? originAddressUrl(bridgeOut.chainId, record.recipient)
    : l1AddressUrl(record.recipient)
  const recipientAlias = registration
    ? copy.recipientAlias.registration
    : backup
    ? copy.recipientAlias.backup
    : record.recipientAlias

  const chainFacts = (
    <>
      <DepositFact label={copy.facts.to}>
        {intent === "migration" ? (
          <b>{record.recipientAlias}</b>
        ) : (
          <b>
            <L1AddressLabel
              address={record.recipient}
              name={recipientAlias || undefined}
              href={recipientUrl}
            />
          </b>
        )}
      </DepositFact>
      {record.l2TxHash ? (
        <DepositHashFact
          label={copy.facts.txHash}
          hash={record.l2TxHash}
          url={l2TxUrl(config.network, config.nodeUrl, record.l2TxHash)}
        />
      ) : (
        <DepositFact label={copy.facts.txHash}>
          <b>--</b>
        </DepositFact>
      )}
      {record.source === "paylink" && (
        <DepositFact label={copy.facts.from}>
          <b>{copy.facts.paymentLink}</b>
        </DepositFact>
      )}
      <DepositFact label={copy.facts.token}>
        <b>
          <Hops
            hops={
              receivedSymbol === burnedSymbol
                ? [burnedHop]
                : [
                    burnedHop,
                    {
                      label: landedLabel(receivedSymbol),
                      icon: tokenOption && (
                        <img src={receiveAssetIcon(tokenOption.id)} alt="" width={16} height={16} />
                      ),
                    },
                  ]
            }
          />
        </b>
      </DepositFact>
      <DepositFact label={copy.facts.network}>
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
      </DepositFact>
    </>
  )
  const hashFacts = (
    <>
      {record.l1TxHash && (
        <DepositHashFact
          label={copy.facts.l1Tx}
          hash={record.l1TxHash}
          url={l1TxUrl(record.l1TxHash)}
        />
      )}
      {recoveryTx && (
        <DepositHashFact
          label={backupFunding.recovery.recoveryTx}
          hash={recoveryTx}
          url={l1TxUrl(recoveryTx)}
        />
      )}
      {record.finalizeTxHash && (
        <DepositHashFact
          label={copy.facts.finalizationTx}
          hash={record.finalizeTxHash}
          url={l1TxUrl(record.finalizeTxHash)}
        />
      )}
      {record.swapExecuteTxHash && (
        <DepositHashFact
          label={copy.facts.swapTx}
          hash={record.swapExecuteTxHash}
          url={l1TxUrl(record.swapExecuteTxHash)}
        />
      )}
      {record.recoveryTarget && (
        <DepositFact label={copy.facts.recoveredTo}>
          <b>
            <L1AddressLabel address={record.recoveryTarget} />
          </b>
        </DepositFact>
      )}
      {record.recoveryTxHash && (
        <DepositHashFact
          label={copy.facts.recoveryTx}
          hash={record.recoveryTxHash}
          url={l1TxUrl(record.recoveryTxHash)}
        />
      )}
    </>
  )

  return (
    <Modal
      variant="create"
      label={
        registration
          ? copy.titles.registration
          : backup
          ? backupFundingTitle({ recovery, added }, rowCopy.counterparty.backupPasskeyFee)
          : record.source === "paylink"
          ? copy.titles.paylink
          : copy.titles.withdrawal
      }
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name={backup ? "key" : "tray-withdraw"} size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {amount}
        </GradientText>
        <small>{whenLabel(record.endTime ?? record.startTime, today)}</small>
      </div>

      {notice && <p className="ww-txd__notice">{notice}</p>}

      <div className="ww-sheet__facts">
        <DepositFact label={copy.facts.status}>
          <DepositStatusValue
            {...(backupLabel
              ? { label: backupLabel, badge: STATUS_STYLE[backupLabel] }
              : withdrawalStatus(record))}
          />
        </DepositFact>
        {backup ? (
          <>
            {fee ? (
              <>
                <DepositFact label={copy.facts.fee}>
                  <b>-{dollars(fee.amount)}</b>
                </DepositFact>
                {held && (
                  <DepositFact label={fee.returned ? backupFunding.returned : copy.backup.hold}>
                    <b>{held}</b>
                  </DepositFact>
                )}
              </>
            ) : (
              <DepositFact label={copy.sent}>
                <b>{usdFigure(amounts.grossDisplay)}</b>
              </DepositFact>
            )}
            {deposited && (
              <DepositFact label={backupFunding.recovery.sentBack}>
                <b>{dollars(BigInt(deposited))}</b>
              </DepositFact>
            )}
            <details className="ww-sheet__more">
              <summary>
                {copy.details}
                <Icon name="chevron-down" size={16} className="ww-sheet__more-chevron" />
              </summary>
              <div className="ww-sheet__more-facts">
                {chainFacts}
                {hashFacts}
              </div>
            </details>
          </>
        ) : (
          <>
            {chainFacts}
            <DepositFact label={copy.sent}>
              <b data-testid="withdrawal-detail-sent">
                {coins(amounts.grossAtomic, amounts.grossDisplay)}
              </b>
            </DepositFact>
            {estimate && (
              <DepositFact label={copy.facts.exchangeRate}>
                <b>$1 = {tokenAmount(String(estimate.rate))}</b>
              </DepositFact>
            )}
            {swap?.gas && !unpaid && (
              <DepositFact label={copy.facts.arrivesAsGas}>
                <b>
                  {usdFigure(swap.gas.daiDisplay)}
                  {swap.gas.ethOutDisplay &&
                    fmt(copy.ethOut, { amount: tokenAmount(swap.gas.ethOutDisplay) })}
                </b>
              </DepositFact>
            )}
            {showBreakdown && (
              <DepositFact label={copy.facts.fee}>
                <b data-testid="withdrawal-detail-fee">
                  -
                  {unit
                    ? assetFigure(amounts.feeAtomic, record.tokenDecimals, unit)
                    : usdFigure(amounts.feeDisplay)}
                </b>
              </DepositFact>
            )}
            {showMigration && (
              <>
                <DepositFact label={copy.facts.oldVersionFee}>
                  <b>-{usdFigure(migration.exitFeeDisplay)}</b>
                </DepositFact>
                <DepositFact label={copy.facts.newVersionFee}>
                  <b>-{usdFigure(migration.arrivalFeeDisplay)}</b>
                </DepositFact>
              </>
            )}
            {showSwapFee && (
              <DepositFact label={copy.facts.fee}>
                <b>-{usdFigure(swap.feeDisplay)}</b>
              </DepositFact>
            )}
            {hashFacts}
            {showBreakdown && (
              <>
                <hr className="ww-divider" />
                <DepositFact label={recipientLabel}>
                  <b data-testid="withdrawal-detail-received">
                    {coins(amounts.netAtomic, amounts.netDisplay)}
                  </b>
                </DepositFact>
              </>
            )}
            {showMigration && (
              <>
                <hr className="ww-divider" />
                <DepositFact label={copy.facts.youllReceive}>
                  <b>~{usdFigure(migration.netDisplay)}</b>
                </DepositFact>
              </>
            )}
            {estimate && swapOption && (
              <>
                <hr className="ww-divider" />
                <DepositFact
                  label={
                    !bridgeOut
                      ? recipientLabel
                      : bridgeOut.filledAmount
                      ? copy.recipientReceived
                      : copy.minimumReceived
                  }
                >
                  <b>
                    {tokenAmount(estimate.outDisplay)} {landedLabel(swapOption.symbol)}
                  </b>
                </DepositFact>
              </>
            )}
          </>
        )}
      </div>

      {note && <p className="ww-sheet__note">{note}</p>}
      {onCheckAgain && (
        <PrimaryGradientButton
          title={copy.checkAgain}
          buttonStyle={exit ? "secondary" : undefined}
          onClick={onCheckAgain}
        />
      )}
      {exit && <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />}
      {onOpenPasskeys && (
        <PrimaryGradientButton
          title={backupFunding.recovery.openPasskeys}
          onClick={onOpenPasskeys}
        />
      )}
    </Modal>
  )
}
