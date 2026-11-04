import { useState, type ReactNode } from "react"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { Modal } from "../../../ui/Modal"
import { StyledQr } from "../../../ui/StyledQr"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { useTabBoundOperation } from "../../operations/operations"
import { BroadcastStatusRow } from "../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import { DepositFact } from "../../../ui/screens/DepositFact"
import { tokenAmountLabel } from "../AddressLimits"
import type { DepositTokenOption } from "../../sipa/loadDepositFacts"
import { WaitingBlock } from "../WaitingBlock"
import { L1AddressText } from "../../../ui/L1AddressText"
import ethBadge from "../../../assets/deposit/eth-fill.svg"
import { fmt } from "../../../lib/fmt"
import copy from "./DepositAddressSheet.copy"

/** Creating: no address to show yet. Waiting: copied, watching the address. Spotted: funds seen. */
export type DepositSheetPhase = "creating" | "ready" | "waiting" | "spotted"

/** Why a spotted amount is not simply credited: over the per-transaction limit, or over what capacity takes now. */
export type DepositSpottedProblem = "limit" | "capacity"

/** The coin with its Ethereum badge, on the coin rows and the sheet header. */
export function CoinIcon({ token, size = 44 }: { token: DepositTokenOption; size?: number }) {
  return (
    <span className="ww-deposit-sheet__coin" style={{ width: size, height: size }}>
      <img src={token.icon} alt="" width={size} height={size} />
      <span className="ww-deposit-sheet__coin-badge">
        <img src={ethBadge} alt="" width={10} height={10} />
      </span>
    </span>
  )
}

/** One label and value line of the limits drawer. */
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
    <div className="ww-deposit-sheet__row">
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

/**
 * The address for one coin, from its creation to the funds being spotted. The screen owns the
 * address, the balance reads and the phase; the sheet only shows them and asks for copies and reads.
 */
export function DepositAddressSheet({
  token,
  chainName,
  phase,
  publishing = false,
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
  onOpenActivity,
  ask,
  onClose,
}: {
  token: DepositTokenOption
  chainName: string
  phase: DepositSheetPhase
  /** The address's broadcast has not landed. Shown only once funds wait on it. */
  publishing?: boolean
  /** Why the address is not here yet, when it is not just slow. */
  creatingNote?: string
  address?: string
  /** The EIP-681 transfer URI the QR encodes; absent while nothing may be scanned. */
  paymentUri?: string
  canCopy: boolean
  copied: boolean
  onCopy: () => void
  /** The last balance read at the address. */
  balance: bigint
  lastReadAt?: number
  /** A balance read is out. */
  checking: boolean
  onCheck: () => void
  funded?: bigint
  /** What the spotted amount credits after the fee, as a `$` figure; absent for a swapped coin. */
  arriving?: string
  /** The settlement token a spotted amount is swapped into, when the coin is not it. */
  swapInto?: string
  /** The `$` figure that fits right now, on the limits row. */
  limitNow: string
  /** The limits drawer's rows; no drawer without them. */
  limits?: ReactNode
  /** Why capacity holds a deposit sent now: zero, short, or unreadable. */
  capacityNote?: string
  /** Minutes from spotted to credited; unknown until the chain's timing is read. */
  arrivalMinutes?: number
  /** The connected-wallet path: the sheet closes and the funding flow takes over. */
  onPayWithWallet?: () => void
  walletLabel?: string
  /** The last balance read failed. */
  readError?: boolean
  problem?: DepositSpottedProblem
  /** The per-transaction limit as a `$` figure, named when the spotted amount is over it. */
  limitLabel?: string
  onOpenActivity?: () => void
  /** How much to send, when the address asks for a set amount. */
  ask?: ReactNode
  onClose: () => void
}) {
  const phone = usePhoneLayout()
  // The bell's colors: gold while this page runs work that closing would lose, green when closing is safe.
  const tabBound = !!useTabBoundOperation()
  const [limitsOpen, setLimitsOpen] = useState(false)
  const { symbol, decimals } = token
  const copiedNow = copied && phase === "ready"
  const arrivalPhrase =
    arrivalMinutes === undefined
      ? copy.arrivalFew
      : fmt(copy.arrivalMinutes, { minutes: arrivalMinutes })
  const fundedLabel = tokenAmountLabel(funded ?? 0n, decimals, symbol)

  const title =
    phase === "creating"
      ? copy.title.creating
      : phase === "ready"
      ? fmt(copy.title.ready, { symbol })
      : phase === "waiting"
      ? fmt(copy.title.waiting, { symbol })
      : fmt(copy.title.spotted, { amount: fundedLabel })
  const subtitle =
    phase === "creating"
      ? creatingNote ?? copy.subtitle.creating
      : phase === "ready"
      ? fmt(copy.subtitle.ready, { symbol })
      : phase === "waiting"
      ? fmt(copy.subtitle.waiting, { symbol })
      : problem === "limit"
      ? fmt(copy.subtitle.limit, { limit: limitLabel ?? copy.subtitle.limitFallback })
      : problem === "capacity"
      ? fmt(copy.subtitle.capacity, { arrival: arrivalPhrase })
      : fmt(copy.subtitle.arriving, { arrival: arrivalPhrase })
  const spottedWhen =
    problem === "capacity"
      ? copy.spotted.whenCapacity
      : arrivalMinutes === undefined
      ? copy.spotted.whenFew
      : fmt(copy.spotted.whenMinutes, { minutes: arrivalMinutes })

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
      <span className="ww-deposit-sheet__hint">{copy.waitingForAddress}</span>
    )
  /**
   * The address card; while waiting it also carries the live status, one card for one address. A
   * phone has no code, so its card is the sheets' fact card: Network, the address on one row
   * shortened in the middle, and the broadcast as a Status row. Desktop keeps the compact card with
   * the code and the full address under it.
   */
  const card = (live?: ReactNode) =>
    phone ? (
      <div className="ww-sheet__facts ww-deposit-sheet__rows">
        <DepositFact label={copy.network}>
          <b>{chainName}</b>
        </DepositFact>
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
      <div className={`ww-deposit-sheet__card${live ? " ww-deposit-sheet__card--live" : ""}`}>
        <span className="ww-deposit-sheet__pill">
          <span>{copy.network}</span>
          <b>{chainName}</b>
        </span>
        {phase === "creating" ? (
          <div className="ww-deposit-sheet__qr ww-deposit-sheet__qr--pulse" aria-hidden="true" />
        ) : (
          showQr && (
            <div className="ww-deposit-sheet__qr-wrap">
              <div
                className={`ww-deposit-sheet__qr${
                  phase === "waiting" ? " ww-deposit-sheet__qr--pulse" : ""
                }`}
                aria-label={copy.qr}
              >
                <StyledQr value={paymentUri} icon={token.icon} />
              </div>
              {copiedNow && (
                <span className="ww-deposit-sheet__chip">
                  <span className="ww-deposit-sheet__chip-check">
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

  return (
    <Modal
      variant="bare"
      label={copy.label}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        {phase === "waiting" || phase === "creating" ? (
          <span className="ww-deposit-sheet__coin-spin" aria-busy="true">
            <span
              className={`ww-deposit-sheet__coin-ring ${tabBound ? "is-tab-bound" : "is-safe"}`}
            />
            <CoinIcon token={token} />
          </span>
        ) : phase === "spotted" ? (
          <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />
        ) : (
          <CoinIcon token={token} />
        )}
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
        <p className={phase === "creating" || phase === "ready" ? "" : "ww-deposit-sheet__sub--sm"}>
          {subtitle}
        </p>
        {phase !== "spotted" && ask}
      </div>

      {phase === "spotted" ? (
        <>
          <div
            className={`ww-deposit-sheet__status ${
              problem === "limit"
                ? "ww-deposit-sheet__status--held"
                : "ww-deposit-sheet__status--spotted"
            }`}
          >
            <span className="ww-deposit-sheet__dot" />
            <span className="ww-deposit-sheet__status-text">
              <b>
                {problem === "limit"
                  ? copy.spotted.limit
                  : problem === "capacity"
                  ? copy.spotted.capacity
                  : copy.spotted.arriving}
              </b>
              <span data-testid="deposit-arriving">
                {fmt(copy.spotted.sent, { amount: fundedLabel })}
                {problem === "limit"
                  ? copy.spotted.recovery
                  : `${arriving ? fmt(copy.spotted.arrivingAmount, { amount: arriving }) : ""}${fmt(
                      copy.spotted.when,
                      { when: spottedWhen },
                    )}`}
              </span>
              {swapInto && problem !== "limit" && (
                <span data-testid="deposit-swap-line">
                  {fmt(copy.spotted.swap, { token: swapInto })}
                </span>
              )}
            </span>
            {problem !== "limit" && <Spinner size={26} />}
          </div>
          {/* Funds wait at the address until its broadcast lands. */}
          {publishing && !problem && address && <BroadcastStatusRow address={address} />}
          <p className="ww-deposit-sheet__note">
            {problem === "limit" ? copy.note.limit : copy.note.close}
          </p>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
            onClick={problem === "limit" && onOpenActivity ? onOpenActivity : onClose}
          >
            {problem === "limit" && onOpenActivity ? copy.openActivity : copy.close}
          </button>
        </>
      ) : (
        <>
          {phase === "waiting"
            ? card(
                <WaitingBlock
                  line={fmt(copy.balance, {
                    amount: tokenAmountLabel(balance, decimals, symbol),
                  })}
                  lastReadAt={lastReadAt}
                  readError={readError}
                  checking={checking}
                  onCheck={onCheck}
                />,
              )
            : card()}
          {capacityNote && phase !== "creating" && (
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
          ) : phase === "ready" ? (
            <>
              <PrimaryGradientButton
                title={copiedNow ? copy.copiedCta : copy.copy}
                leadingIcon={copiedNow ? "check" : "file-copy"}
                isDisabled={!canCopy}
                onClick={onCopy}
                className="ww-deposit-sheet__cta"
                testId="deposit-copy"
              />
              {onPayWithWallet && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit-sheet__wallet"
                  disabled={!canCopy}
                  onClick={onPayWithWallet}
                  data-testid="deposit-pay-with-wallet"
                >
                  {walletLabel}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost ww-deposit-sheet__ghost--wide"
                onClick={onCopy}
              >
                {copied ? copy.copiedCta : copy.copyAgain}
              </button>
            </>
          )}
          {phase !== "waiting" && limits && (
            <div className="ww-deposit-sheet__limits" data-testid="address-limits">
              <button
                type="button"
                className="zkm-btn-reset ww-deposit-sheet__limits-head"
                aria-expanded={limitsOpen}
                onClick={() => setLimitsOpen((o) => !o)}
              >
                <span>{copy.limits}</span>
                <b>
                  {fmt(copy.limitNow, { limit: limitNow })}
                  <Icon name={limitsOpen ? "chevron-up" : "chevron-down"} size={12} />
                </b>
              </button>
              {limitsOpen && <div className="ww-deposit-sheet__limits-body">{limits}</div>}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
