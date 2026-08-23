import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import { Card, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingModal, OnboardingSpinnerBody } from "../OnboardingModal"
import {
  DepositTermsRows,
  depositTotal,
  formatTokenAmount,
  type DepositTerms,
} from "./DepositTermsRows"

/**
 * The registration screen before the address exists (registration-fee.md Campaign): the deposit
 * terms and what the campaign granted, then, on Deposit, the passkey ceremony and the claim run
 * under the same terms (`busy`) until the pending step reveals the address in this same frame.
 * `free` and `deadline` are the hand-off's hints; the claim after the passkey is what decides.
 */
export function DepositTermsModal({
  handle,
  chainLabel,
  deadline,
  busy,
  busyLabel,
  error,
  onDeposit,
  onEnterLater,
  onCancel,
  onClose,
  ...terms
}: DepositTerms & {
  handle: string
  chainLabel: string
  /** Reservation deadline, unix seconds, when the hand-off carried one. */
  deadline?: number
  /** The ceremony or the claim is running: the spinner replaces the actions. */
  busy: boolean
  busyLabel: string
  /** The last attempt's failure, shown inline so Deposit can be retried. */
  error?: string
  /** Go get the deposit address (the passkey first, then the claim). */
  onDeposit: () => void
  /** Free names only: open the wallet now and deposit before the reservation ends. */
  onEnterLater: () => void
  /** Stops watching the in-flight ceremony/claim. */
  onCancel: () => void
  onClose: () => void
}) {
  const total = depositTotal(terms)
  const totalLabel = formatTokenAmount(total, terms.tokenDecimals, terms.tokenSymbol)
  const deadlineMs = deadline === undefined ? undefined : deadline * 1000
  const sendLine =
    total > 0n
      ? `Send at least ${totalLabel} on ${chainLabel} and '${handle}.zk.money' is yours the moment it lands.`
      : `Send ${terms.tokenSymbol} on ${chainLabel} and '${handle}.zk.money' is yours the moment it lands.`
  return (
    <OnboardingModal onClose={busy ? undefined : onClose} className="ww-modal--create">
      <div className="ww-invite-modal-head">
        <span className="ww-invite-modal-badge">
          <Icon name="at" size={28} color="#fff" />
        </span>
        <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
          Register <br />@{handle}
        </h2>
      </div>
      {terms.free && (
        <p className="ww-deposit-terms__benefit">
          <Icon name="check-circle" size={16} color="var(--accent-green)" />
          Free registration from the campaign. The fee is waived.
        </p>
      )}
      <ul className="ww-invite-facts">
        <li>
          <Icon name="install" size={20} />
          {terms.free
            ? `Deposit the minimum to register @${handle}, or enter first and deposit later.`
            : sendLine}
        </li>
        {deadlineMs !== undefined && (
          <li>
            <Icon name="clock" size={20} />
            Reserved for you until {formatDateLabel(deadlineMs)}, {formatTimeLabel(deadlineMs)}.
          </li>
        )}
      </ul>
      <Card radius={12} padding="10px 14px" style={{ marginBottom: 16 }}>
        <DepositTermsRows {...terms} />
      </Card>
      {busy ? (
        <OnboardingSpinnerBody label={busyLabel} cancelLabel="Cancel" onCancel={onCancel} />
      ) : (
        <>
          {error && (
            <p className="ww-invite-modal-error" role="alert">
              {error}
            </p>
          )}
          <PrimaryGradientButton
            title={total > 0n ? `Deposit ${totalLabel}` : "Deposit"}
            onClick={onDeposit}
          />
          {terms.free && (
            <button
              type="button"
              className="zkm-btn-reset ww-invite__link"
              style={{
                display: "block",
                width: "fit-content",
                margin: "16px auto 0",
                fontSize: 14,
              }}
              onClick={onEnterLater}
            >
              Enter now, deposit later
            </button>
          )}
        </>
      )}
    </OnboardingModal>
  )
}
