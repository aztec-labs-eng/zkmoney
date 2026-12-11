import {
  ConfirmationSheetDetailRow,
  GradientSpinner,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useSession, useOpenSession } from "../../session/session"
import { l2TxUrl } from "../../lib/explorer"
import { rowTimestamp, shortAddr } from "../parts/format"
import { Modal } from "../parts/Modal"
import { BalanceSkeleton, TextSkeleton } from "../parts/Skeletons"
import { closedLinkMessage } from "@obsidion/wallet-features/paylink/claimWindow"
import claimWindowCopy from "@obsidion/wallet-features/paylink/claimWindow.copy"
import type { LinkStatus, PaymentLink } from "@obsidion/wallet-features/paylink/types"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../operations/OperationHandOff/OperationHandOff"
import working from "@obsidion/wallet-features/operations/workingWarning.copy"
import {
  actionUpgradeTitle,
  claimUpgradeLead,
} from "@obsidion/wallet-features/migration/upgradeCopy"
import copy from "@obsidion/wallet-features/paylink/ClaimLinkModal/ClaimLinkModal.copy"

const BADGE_STYLE = {
  unclaimed: "awaitingClaim",
  claimed: "paid",
  expired: "cancelled",
  retired: "cancelled",
  unrecognized: "cancelled",
} as const satisfies Record<LinkStatus, string>

/**
 * Claim prompt for an inbound paylink, shown over Home (ULT-671 page 6): Decline / Accept. Declining only dismisses the prompt — the link stays claimable from its URL. The claim
 * itself runs through useClaimLinkFlow, which swaps this prompt for ClaimProvingModal.
 */
export function ClaimLinkModal({
  link,
  claimWait,
  countdown,
  loading = false,
  mustUpgrade = false,
  waiting,
  onRetryRead,
  onClose,
  onClaim,
  onClaimToL1,
}: {
  link: PaymentLink
  /** Seconds until a claim is offered: a countdown while positive, none offered while the window
   *  or chain time is unknown. */
  claimWait: number | undefined
  /** The countdown label while `claimWait` is positive. */
  countdown: string | undefined
  /** The escrow note (amount, memo) is still being read. */
  loading?: boolean
  /** The account must upgrade to the current rollup first: Claim opens the upgrade instead. */
  mustUpgrade?: boolean
  /** Why the claim must wait, shown in place of the lead. */
  waiting?: string
  /** Set when the note could not be read, so the claim window is unknown: offers a re-read. */
  onRetryRead?: () => void
  onClose: () => void
  onClaim: () => void
  /** Open the external-wallet claim sheet instead of claiming into the wallet. */
  onClaimToL1?: () => void
}) {
  const { config, wallClock } = useSession().page
  const now = useStore(wallClock)
  const closed = closedLinkMessage(link.status)
  const busy = useUserFlowActive(useSession())
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const timingPending = claimWait === undefined
  return (
    <Modal variant="create" label={copy.title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-claim-modal__head">
          <StatusBadge
            label={claimWindowCopy.status[link.status]}
            badgeStyle={BADGE_STYLE[link.status]}
          />
          {loading ? (
            <BalanceSkeleton />
          ) : (
            link.amount && <span className="ww-claim-modal__amount">${link.amount}</span>
          )}
          <div className="ww-claim-modal__copy">
            <span className="ww-claim-modal__title">{copy.title}</span>
            <span className="ww-claim-modal__sub">
              {closed
                ? closed
                : mustUpgrade
                ? claimUpgradeLead
                : waiting
                ? waiting
                : copy.acceptLead}
            </span>
          </div>
        </div>

        <div className="ww-review-card">
          {/* Always shown: the note arrives after the modal opens, and a row that comes or goes shifts the buttons. */}
          <ConfirmationSheetDetailRow
            label={copy.note}
            value={loading ? <TextSkeleton /> : link.memo || "—"}
          />
          <ConfirmationSheetDetailRow label={copy.date} value={rowTimestamp(now, now)} />
          {link.txHash && (
            <ConfirmationSheetDetailRow
              label={copy.txHash}
              value={
                <a
                  className="ww-request-detail__hash"
                  href={l2TxUrl(config.network, config.nodeUrl, link.txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddr(link.txHash)}
                  <Icon name="share-box" size={16} color="currentColor" />
                </a>
              }
            />
          )}
        </div>

        {closed ? (
          <PrimaryGradientButton
            title={copy.goToWallet}
            buttonStyle="secondary"
            onClick={onClose}
          />
        ) : mustUpgrade ? (
          <div className="ww-claim-modal__actions">
            <PrimaryGradientButton title={copy.decline} buttonStyle="secondary" onClick={onClose} />
            <PrimaryGradientButton
              title={actionUpgradeTitle.claim}
              isDisabled={busy}
              onClick={onClaim}
            />
          </div>
        ) : onRetryRead ? (
          <div className="ww-claim-modal__actions">
            <span className="ww-claim-modal__sub">{copy.timingUnknown}</span>
            <PrimaryGradientButton
              title={copy.tryAgain}
              buttonStyle="secondary"
              onClick={onRetryRead}
            />
          </div>
        ) : claimWait ? (
          <div className="ww-claim-modal__actions">
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="ww-claim-modal__sub">{countdown}</span>
              <span className="ww-claim-modal__sub">{copy.waitReason}</span>
            </div>
            <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
          </div>
        ) : (
          <>
            <div className="ww-claim-modal__actions">
              <PrimaryGradientButton
                title={copy.decline}
                buttonStyle="secondary"
                onClick={onClose}
              />
              <PrimaryGradientButton
                title={busy ? busyLabel : timingPending ? copy.checking : copy.accept}
                isDisabled={busy || timingPending}
                onClick={onClaim}
              />
            </div>
            {onClaimToL1 && (
              <button
                type="button"
                className="zkm-btn-reset ww-claim-modal__alt"
                disabled={timingPending}
                onClick={onClaimToL1}
              >
                {copy.claimToL1}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/**
 * The claim sheet (ULT-671 page 7): the beats that need the user present, with the don't-close
 * warning, until the claim is handed to the bell. No close control: leaving mid-beat is what the
 * warning is about.
 */
export function ClaimProvingModal({ onLeave }: { onLeave: () => void }) {
  return (
    <Modal variant="create" label={copy.claiming}>
      <OperationHandOff
        onLeave={onLeave}
        renderWorking={(passkey, child, hint) => (
          <div className="ww-create-modal__body ww-claim-proving">
            <div className="ww-claim-proving__status">
              <GradientSpinner size={48} />
              <span className="ww-claim-proving__label">
                {passkey === "signing" ? copy.signing : child ?? copy.beats.building}
              </span>
              {hint}
            </div>
            <span className="ww-claim-proving__warning">
              {working.keepOpen}
              <br />
              {working.closing}
            </span>
          </div>
        )}
      />
    </Modal>
  )
}
