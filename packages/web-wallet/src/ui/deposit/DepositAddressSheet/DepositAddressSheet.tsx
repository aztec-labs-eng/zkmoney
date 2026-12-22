import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { ChainIcon } from "../../parts/ChainIcon/ChainIcon"
import { useSession, useOpenSession } from "../../../session/session"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { CornerButton } from "../../parts/flow/CornerButton/CornerButton"
import { Modal } from "../../parts/Modal"
import { StyledQr } from "../../parts/StyledQr"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useTabBoundOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { BroadcastStatusRow } from "../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import { DepositFact } from "../../parts/DepositFact"
import { tokenAmountLabel } from "../AddressLimits"
import { WaitingBlock } from "../WaitingBlock/WaitingBlock"
import { L1AddressText } from "../../parts/L1AddressText"
import { fmt, fmtNodes } from "../../../lib/fmt"
import {
  RING_TOKEN_SIZE,
  RingStage,
  ringStageSheet,
  type RingPhase,
  type RingStageBlock,
} from "../../parts/flow/RingStage/RingStage"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import { depositTokenIcon } from "../../parts/CoinIcon/coinIcons"
import copy from "@obsidion/wallet-features/deposit/DepositAddressSheet/DepositAddressSheet.copy"
import pausedCopy from "@obsidion/wallet-features/registration/registrationPaused.copy"
import styles from "./DepositAddressSheet.module.css"
import type { DepositTokenOption } from "@obsidion/front-core"

export type DepositSheetPhase = "creating" | "ready" | "waiting" | "spotted"

export type DepositSpottedProblem = "limit" | "capacity"

export function LimitsRow({
  label,
  value,
  info,
  action,
  testId,
}: {
  label: string
  value: ReactNode
  info?: ReactNode
  action?: ReactNode
  testId?: string
}) {
  return (
    <div className={styles.row}>
      <span>
        {label}
        {info}
      </span>
      <b>
        <span data-testid={testId}>{value}</span>
        {action}
      </b>
    </div>
  )
}

export interface SpottedView {
  amount: string
  arriving?: string
  swapInto?: string
  problem?: DepositSpottedProblem
  minutes?: number
  limit?: string
  arrived?: string
}

export function spottedStage(
  view: SpottedView,
  { onClose, onOpenActivity }: { onClose: () => void; onOpenActivity?: () => void },
): { ring: RingPhase; active: string; blocks: RingStageBlock[] } {
  const { problem, minutes } = view
  const title = fmt(copy.spotted.title, { amount: view.amount })
  const close = { label: copy.close, onClick: onClose }
  if (problem === "limit")
    return {
      ring: "failed",
      active: "limit",
      blocks: [
        {
          key: "limit",
          title,
          line: fmt(copy.spotted.limit, { limit: view.limit ?? copy.spotted.limitFallback }),
          note: copy.spotted.limitNote,
          button: onOpenActivity ? { label: copy.openActivity, onClick: onOpenActivity } : close,
        },
      ],
    }
  const arrival = minutes === undefined ? copy.arrivalFew : fmt(copy.arrivalMinutes, { minutes })
  const arrived = view.arrived !== undefined
  const activity = fmtNodes(sendCopy.arrived.note, {
    activity: arrived ? (
      <Link to="/activity" onClick={onClose}>
        {sendCopy.arrived.activity}
      </Link>
    ) : (
      sendCopy.arrived.activity
    ),
  })
  return {
    ring: arrived ? "arrived" : "arriving",
    active: arrived ? "arrived" : problem ?? "arriving",
    blocks: [
      {
        key: "arriving",
        chip: {
          text:
            minutes === undefined
              ? sendCopy.arriving.chip
              : fmt(sendCopy.chipAbout, { chip: sendCopy.arriving.chip, minutes }),
          tone: "live",
        },
        title,
        line: view.arriving
          ? fmt(copy.spotted.arriving, { amount: view.arriving })
          : view.swapInto
          ? fmt(copy.spotted.swapping, { token: view.swapInto })
          : fmt(copy.spotted.sent, { amount: view.amount }),
        note: sendCopy.arriving.note,
        button: close,
      },
      {
        key: "capacity",
        chip: { text: copy.spotted.capacityChip, tone: "live" },
        title,
        line: fmt(copy.spotted.capacity, { arrival }),
        note: sendCopy.arriving.note,
        button: close,
      },
      {
        key: "arrived",
        chip: { text: sendCopy.arrived.chip, tone: "done" },
        title: fmt(sendCopy.arrived.landedLine, {
          amount: view.arrived ?? view.arriving ?? view.amount,
        }),
        line: sendCopy.arrived.line,
        note: activity,
        button: { label: sendCopy.arrived.done, onClick: onClose },
      },
    ],
  }
}

export function DepositAddressSheet({
  token,
  tokenUnits = false,
  chainId,
  chainName,
  phase,
  publishing = false,
  withheld = false,
  paused = false,
  creatingNote,
  address,
  paymentUri,
  canCopy,
  copied,
  onCopy,
  balance,
  lastReadAt,
  checking,
  onCheck,
  funded,
  arriving,
  swapInto,
  limitNow,
  limits,
  capacityNote,
  arrivalMinutes,
  onPayWithWallet,
  walletLabel = copy.walletLabel,
  readError = false,
  problem,
  limitLabel,
  arrived,
  onOpenActivity,
  ask,
  onBack,
  onClose,
}: {
  token: DepositTokenOption
  tokenUnits?: boolean
  chainId: number
  chainName: string
  phase: DepositSheetPhase
  publishing?: boolean
  withheld?: boolean
  paused?: boolean
  creatingNote?: string
  address?: string
  paymentUri?: string
  canCopy: boolean
  copied: boolean
  onCopy: () => void
  balance: bigint
  lastReadAt?: number
  checking: boolean
  onCheck: () => void
  funded?: bigint
  arriving?: string
  swapInto?: Pick<DepositTokenOption, "symbol">
  limitNow: string | undefined
  limits?: ReactNode
  capacityNote?: string
  arrivalMinutes?: number
  onPayWithWallet?: () => void
  walletLabel?: string
  readError?: boolean
  problem?: DepositSpottedProblem
  limitLabel?: string
  arrived?: string
  onOpenActivity?: () => void
  ask?: ReactNode
  onBack?: () => void
  onClose: () => void
}) {
  const { l1Chain } = useSession().page.config
  const phone = usePhoneLayout()
  const tabBound = !!useTabBoundOperation(useOpenSession())
  const [limitsOpen, setLimitsOpen] = useState(false)
  const { symbol, decimals } = token
  const copiedNow = copied && phase === "ready"

  const head = withheld && phase !== "spotted" ? "creating" : phase
  const title = paused
    ? pausedCopy.title
    : head === "creating"
    ? copy.title.creating
    : head === "ready"
    ? fmt(copy.title.ready, { symbol })
    : fmt(copy.title.waiting, { symbol })
  const subtitle =
    head === "creating"
      ? creatingNote ?? copy.subtitle.creating
      : head === "ready"
      ? fmt(copy.subtitle.ready, { symbol, chain: chainName })
      : fmt(copy.subtitle.waiting, { symbol, chain: chainName })

  const showQr = !phone && !!paymentUri
  const copyButton = (className: string, children: ReactNode) =>
    address ? (
      <button
        type="button"
        className={className}
        data-testid="deposit-address"
        title={address}
        aria-label={copied ? copy.copied : copy.copy}
        disabled={!canCopy}
        onClick={onCopy}
      >
        {children}
      </button>
    ) : (
      <span className={styles.hint}>{copy.waitingForAddress}</span>
    )
  const payWithWallet = onPayWithWallet && (
    <button
      type="button"
      className={`zkm-btn-reset ${styles.wallet}`}
      disabled={!canCopy}
      onClick={onPayWithWallet}
      data-testid="deposit-pay-with-wallet"
    >
      {walletLabel}
    </button>
  )
  const card = (live?: ReactNode) =>
    phone ? (
      <div className={`ww-sheet__facts ${styles.rows}`}>
        <DepositFact label={copy.address}>
          {copyButton(
            "zkm-btn-reset ww-deposit-sheet__addr ww-deposit-sheet__addr--row",
            address && <L1AddressText address={address} cut />,
          )}
        </DepositFact>
        {address && (
          <DepositFact label={copy.status}>
            <span data-testid="deposit-status">{copy.awaiting}</span>
          </DepositFact>
        )}
        {live}
      </div>
    ) : (
      <div className={`${styles.card}${live ? ` ${styles.cardLive}` : ""}`}>
        {phase === "creating" ? (
          <div className={`${styles.qr} ww-deposit-sheet__qr--pulse`} aria-hidden="true" />
        ) : (
          showQr && (
            <div className={styles.qrWrap}>
              <div className={styles.qr} aria-label={copy.qr}>
                <StyledQr value={paymentUri} icon={depositTokenIcon(token.symbol)} />
              </div>
              {copiedNow && (
                <span className={styles.chip} data-testid="deposit-copied-chip">
                  <span className={styles.chipCheck}>
                    <Icon name="check" size={10} color="#fff" strokeWidth={3} />
                  </span>
                  {copy.chip}
                </span>
              )}
            </div>
          )
        )}
        {copyButton(
          "zkm-btn-reset ww-deposit-sheet__addr",
          address && <L1AddressText address={address} />,
        )}
        {live}
      </div>
    )

  const spotted = phase === "spotted"
  const stage =
    spotted &&
    spottedStage(
      {
        amount: tokenAmountLabel(funded ?? 0n, decimals, symbol),
        arriving,
        swapInto: swapInto?.symbol,
        problem,
        minutes: arrivalMinutes,
        limit: limitLabel,
        arrived,
      },
      { onClose, onOpenActivity },
    )

  return (
    <Modal
      variant="bare"
      label={copy.label}
      className={`ww-deposit-warning ww-deposit-sheet${spotted ? ` ${ringStageSheet}` : ""}`}
      onClose={onClose}
    >
      {onBack && (phase === "ready" || phase === "waiting") && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={onBack} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      {!stage && (
        <div className="ww-deposit-sheet__head">
          {head === "waiting" || head === "creating" ? (
            <span className={styles.coinSpin} aria-busy="true" data-testid="deposit-coin-spin">
              <span
                className={`${styles.coinRing} ${tabBound ? "is-tab-bound" : "is-safe"}`}
                data-testid="deposit-coin-ring"
              />
              <CoinIcon token={token} badge={l1Chain} />
            </span>
          ) : (
            <CoinIcon token={token} badge={l1Chain} />
          )}
          <GradientText size={24} weight={700}>
            {title}
          </GradientText>
          {paused ? (
            <p data-testid="deposit-paused">{pausedCopy.notice}</p>
          ) : (
            <>
              <p className={head === "creating" || head === "ready" ? "" : styles.subSm}>
                {subtitle}
              </p>
              {ask}
            </>
          )}
        </div>
      )}

      {stage ? (
        <div className={styles.spotted} data-testid="deposit-spotted">
          <RingStage
            active={stage.active}
            ring={stage.ring}
            front={<CoinIcon token={token} size={RING_TOKEN_SIZE} />}
            back={<ChainIcon chainId={chainId} name={chainName} size={RING_TOKEN_SIZE} />}
            landing={<CoinIcon token={token} size={RING_TOKEN_SIZE} />}
            credited={swapInto && <CoinIcon token={swapInto} size={RING_TOKEN_SIZE} />}
            blocks={stage.blocks}
          />
          {publishing && !problem && address && <BroadcastStatusRow address={address} />}
        </div>
      ) : paused ? null : (
        <>
          {withheld && address ? (
            <BroadcastStatusRow address={address} />
          ) : phase === "waiting" ? (
            card(
              <WaitingBlock
                line={fmt(tokenUnits ? copy.balanceUnits : copy.balance, {
                  amount: tokenAmountLabel(balance, decimals, symbol),
                })}
                lastReadAt={lastReadAt}
                readError={readError}
                checking={checking}
                onCheck={onCheck}
              />,
            )
          ) : (
            card()
          )}
          {capacityNote && head !== "creating" && (
            <p className="ww-deposit-sheet__fine" role="alert" data-testid="deposit-capacity-note">
              {capacityNote}
            </p>
          )}
          {phase === "creating" ? (
            <PrimaryGradientButton
              title={copy.waiting}
              isDisabled
              className="ww-deposit-sheet__cta"
              onClick={() => {}}
            />
          ) : withheld ? null : phase === "ready" ? (
            <>
              <PrimaryGradientButton
                title={copiedNow ? copy.copiedCta : copy.copy}
                leadingIcon={copiedNow ? "check" : "copy"}
                isDisabled={!canCopy}
                onClick={onCopy}
                className="ww-deposit-sheet__cta"
                testId="deposit-copy"
              />
              {payWithWallet}
            </>
          ) : (
            <>
              <button
                type="button"
                className={`zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost ${styles.ghostWide}`}
                onClick={onCopy}
              >
                {copied ? copy.copiedCta : copy.copyAgain}
              </button>
              {payWithWallet}
            </>
          )}
          {phase !== "waiting" && !withheld && limits && (
            <div className={styles.limits} data-testid="address-limits">
              <button
                type="button"
                className={`zkm-btn-reset ${styles.limitsHead}`}
                aria-expanded={limitsOpen}
                onClick={() => setLimitsOpen((o) => !o)}
              >
                <span>{copy.limits}</span>
                <b>
                  {limitNow === undefined
                    ? copy.limitPending
                    : fmt(copy.limitNow, { limit: limitNow })}
                  <Icon name={limitsOpen ? "chevron-up" : "chevron-down"} size={12} />
                </b>
              </button>
              {limitsOpen && <div className={styles.limitsBody}>{limits}</div>}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
