/**
 * Withdrawal detail — the L2→L1 counterpart of the deposit detail sheet: hero amount over a facts
 * card whose Status row names the leg the tracker is on and flips to Paid when the L1 release
 * lands, or, for a backup passkey funding whose attempt stopped, names its recovery instead. A
 * backup passkey fee leads with the fee and any hold, and folds the chain facts away. The sheet
 * stays open on the live store row, so the status updates as phases advance. A burn that sent L1
 * several messages lists what became of each release in a card of its own.
 *
 * The re-check and the exit it offers are the row's own, handed back so one owner drives the chain
 * watcher and the exit handoff.
 */
import { Fragment } from "react"
import {
  receivedFigure,
  releaseSent,
  swapWithdrawalAmounts,
  withdrawalOutput,
  withdrawalAmounts,
  withdrawalMessages,
  type BackupFee,
  type FundingRecovery,
  type WithdrawalMessageFields,
  type WithdrawalRecord,
  withdrawalWait,
} from "@obsidion/front-core"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import {
  recoveredShare,
  releaseRows,
  releaseTxs,
  type ReleaseState,
} from "@obsidion/wallet-features/flows/withdraw/withdrawalReleases"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { formatUnits, type Hex } from "viem"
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

/** `released` draws no check: nothing says the recipient was paid. */
const RELEASE_BADGE: Record<ReleaseState, StatusBadgeStyle> = {
  releasing: PHASE_BADGE.finalizing_l1,
  released: "cancelled",
  paid: PHASE_BADGE.done,
  recovered: PHASE_BADGE.recovered,
}

/** The phases a withdrawal spends releasing its burn on Ethereum. */
const RELEASING_PHASES: ReadonlySet<WithdrawalRecord["phase"]> = new Set([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

export function withdrawalStatus(
  record: Pick<
    WithdrawalRecord,
    "phase" | "l2TxHash" | "swapExecuteTxHash" | "recoveryTxHash" | "bridgeOut"
  > &
    Partial<WithdrawalMessageFields>,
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
  const { phase, messages } = record
  if (phase === "finalizing_l1" && messages && releaseSent({ messages })) {
    return { ...status, label: copy.waiting.finalization }
  }
  // The shared table names Ethereum; a bridge-out is released toward its destination.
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

/**
 * The row's and the sheet's figure, in dollars like the balance: the burn, or what it cost where
 * the burn overstates that by money sent back, as a backup passkey add's hold or a registration's
 * return. `cost` is in base units.
 */
export function withdrawalHeroAmount(
  record: Pick<WithdrawalRecord, "amount" | "tokenDecimals">,
  cost?: bigint,
): string {
  return `-${usdFigure(
    cost === undefined ? record.amount : formatUnits(cost, record.tokenDecimals),
  )}`
}

export function WithdrawalDetailModal({
  record,
  now,
  intent = record.intent,
  amount,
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
  /** Full text of the notification that opened this detail. */
  notice?: string
  record: WithdrawalRecord
  /** The page clock's time, ms epoch, which the record's wait is measured against. */
  now: number
  /** What the burn paid for, as the feed row reads it: a rebuilt record names none. */
  intent?: WithdrawalRecord["intent"]
  /** Headline figure, as the feed row shows it. */
  amount: string
  fee?: BackupFee
  /** A backup passkey funding whose add finished. */
  added?: true
  /** A backup passkey funding whose add still runs. */
  running?: true
  /** The re-check the row offers, if any. */
  onCheckAgain?: () => void
  /** The exit the row offers, if any: finalize manually, run the swap yourself, or recover. */
  exit?: { title: string; onStart: () => void }
  /** A backup passkey funding whose attempt stopped: the Passkeys panel recovers it, not this sheet. */
  recovery?: FundingRecovery
  onOpenPasskeys?: () => void
  onClose: () => void
}) {
  const { config, demo, wallClock } = useSession().page
  const today = useStore(wallClock, localDay)
  const { l1TxUrl, l1AddressUrl } = l1Links({ config, demo })
  // A registration's or a backup passkey's burn pays this wallet's own deposit address, not a recipient.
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
  const [message, ...others] = withdrawalMessages(record)
  // The txs of a burn's one release are facts of the withdrawal; several are listed on their own.
  const txs = message && !others.length ? releaseTxs(message) : undefined
  const releases = releaseRows(record)
  const amounts = withdrawalAmounts(record)
  const received = record.phase === "done" ? receivedFigure(record) : undefined
  const swap = swapWithdrawalAmounts(record)
  const output = withdrawalOutput(record)
  const swapOption = output ? withdrawalReceiveAsset(output) : undefined
  const burnedSymbol = displayTokenSymbol(record.tokenSymbol)
  const tokenOption = swapOption ?? WITHDRAWAL_RECEIVE_ASSETS.find((o) => o.symbol === burnedSymbol)
  // The Token row: the burned coin, then what the recipient receives where that differs.
  const receivedSymbol = tokenOption?.symbol ?? burnedSymbol
  const landedLabel = (symbol: string) =>
    bridgeTokenLabel(config, "out", record.bridgeOut?.chainId, symbol)
  const burned = WITHDRAWAL_RECEIVE_ASSETS.find((o) => o.symbol === burnedSymbol)
  const burnedIcon = burned && receiveAssetIcon(burned.id)
  const burnedHop = {
    label: burnedSymbol,
    icon: burnedIcon && <img src={burnedIcon} alt="" width={16} height={16} />,
  }
  // A failed exit released nothing, and a recovered one swapped nothing, so neither names a fee or
  // an output figure.
  const unpaid = record.phase === "failed" || record.phase === "recovered"
  // A migration's recipient is the new balance, which also pays the arrival's fee.
  const migration = intent === "migration" ? migrationAmounts(record) : undefined
  // A registration's burn has no recipient to receive a net: the address it pays is swept for the
  // name, so the sheet states what was sent and leaves the withdrawal arithmetic out.
  const showBreakdown =
    !swap &&
    intent !== "migration" &&
    intent !== "registration" &&
    amounts.feeKnown &&
    amounts.netAtomic > 0n &&
    !unpaid
  // A net part of which a recovery took is not the recipient's.
  const showNet = showBreakdown && !recoveredShare(record)
  const showMigration = migration && migration.netAtomic > 0n && !unpaid
  const showSwapFee = swap && swap.feeKnown && swap.swapInputAtomic > 0n && !unpaid
  const estimate = !unpaid ? swap?.estimate : undefined
  const { bridgeOut } = record
  const swapLabel = record.phase === "done" ? copy.recipientReceived : copy.recipientReceives
  // A bridge-out's recipient is on the destination chain, so its own explorer shows it.
  const recipientUrl = bridgeOut
    ? originAddressUrl(bridgeOut.chainId, record.recipient)
    : l1AddressUrl(record.recipient)
  const recipientAlias = registration
    ? copy.recipientAlias.registration
    : backup
    ? copy.recipientAlias.backup
    : record.recipientAlias

  // Where the burn went and what it moved.
  const chainFacts = (
    <>
      <DepositFact label={copy.facts.to}>
        {/* A migration pays this wallet's own arrival address, which means nothing to a user. */}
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
  const l1TxFact = (label: string, hash?: Hex) =>
    hash && <DepositHashFact label={label} hash={hash} url={l1TxUrl(hash)} />
  const hashFacts = (
    <>
      {l1TxFact(copy.facts.l1Tx, txs?.l1TxHash)}
      {recoveryTx && (
        <DepositHashFact
          label={backupFunding.recovery.recoveryTx}
          hash={recoveryTx}
          url={l1TxUrl(recoveryTx)}
        />
      )}
      {l1TxFact(copy.facts.finalizationTx, txs?.userTxHash)}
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
              <b>
                {tokenAmount(amounts.grossDisplay)} {burnedSymbol}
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
                <b>-{usdFigure(amounts.feeDisplay)}</b>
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
            {showNet && (
              <>
                <hr className="ww-divider" />
                {/* What arrived, else the net the burn was planned to pay. */}
                <DepositFact label={received ? copy.recipientReceived : copy.recipientReceives}>
                  <b>
                    {tokenAmount(
                      received
                        ? formatUnits(received.atomic, received.decimals)
                        : amounts.netDisplay,
                    )}{" "}
                    {burnedSymbol}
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
                {/* What the fill paid, else the bridge's minimum or the swap's quoted output. */}
                <DepositFact
                  label={
                    !bridgeOut
                      ? swapLabel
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

      {releases.length > 0 && (
        <div className="ww-sheet__facts" data-testid="withdrawal-releases">
          {releases.map((release, i) => (
            <Fragment key={i}>
              {i > 0 && <hr className="ww-divider" />}
              <DepositFact label={release.amount}>
                <DepositStatusValue
                  label={release.status}
                  badge={RELEASE_BADGE[release.state]}
                  reason={release.payout}
                />
              </DepositFact>
              {release.recoveredTo && (
                <DepositFact label={copy.facts.recoveredTo}>
                  <b>
                    <L1AddressLabel address={release.recoveredTo} />
                  </b>
                </DepositFact>
              )}
              {l1TxFact(copy.facts.l1Tx, release.l1TxHash)}
              {l1TxFact(copy.facts.finalizationTx, release.userTxHash)}
            </Fragment>
          ))}
        </div>
      )}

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
