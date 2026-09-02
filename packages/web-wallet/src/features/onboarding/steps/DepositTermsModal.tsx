import { Card, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingModal, OnboardingSpinnerBody } from "../OnboardingModal"
import { passkeysSupported } from "../../../platform/auth/passkeyCeremony"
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
  /** Open the wallet now and deposit before the reservation ends. Absent when entry is not on offer. */
  onEnterLater?: () => void
  /** Stops watching the in-flight ceremony/claim. */
  onCancel: () => void
  onClose: () => void
}) {
  const supported = passkeysSupported()
  const total = depositTotal(terms)
  const totalLabel = formatTokenAmount(total, terms.tokenDecimals, terms.tokenSymbol)
  const sendLine =
    total > 0n
      ? `Deposit at least ${totalLabel} on ${chainLabel}. @${handle} is yours as soon as it lands.`
      : `Deposit ${terms.tokenSymbol} on ${chainLabel}. @${handle} is yours as soon as it lands.`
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
            ? `Deposit the minimum to register @${handle}${
                onEnterLater ? ", or enter first and deposit later" : ""
              }.`
            : sendLine}
        </li>
      </ul>
      <Card radius={12} padding="8px 14px" style={{ marginBottom: 24 }}>
        <DepositTermsRows {...terms} deadline={deadline} />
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
          {!supported && (
            <p className="ww-invite-modal-error" role="alert">
              <Icon name="alert-triangle" size={14} color="var(--accent-pink)" /> This browser
              doesn't support passkeys. Use a recent version of Chrome, Safari, Edge or Firefox to
              create your account.
            </p>
          )}
          <PrimaryGradientButton
            title={total > 0n ? `Deposit ${totalLabel}` : "Deposit"}
            isDisabled={!supported}
            onClick={onDeposit}
          />
          {onEnterLater && (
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
              disabled={!supported}
            >
              I&apos;ll do this later
            </button>
          )}
        </>
      )}
    </OnboardingModal>
  )
}
