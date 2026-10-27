import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type PaymentRequest,
  type RecurringRequest,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  GradientText,
  PrimaryGradientButton,
  StatusBadge,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { useLinkSharing } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { useActionGuard } from "../../actionGate"
import { periodEthereumLink } from "./periodLink"
import { announceSeriesById, answerSeriesById } from "./recurringRequestActions"
import { recurringSeriesView, type PeriodView, type SeriesAction } from "./recurringView"

const ACTION_TITLE: Record<SeriesAction, string> = {
  resend: "Send again",
  subscribed: "Subscribe",
  declined: "Decline",
  cancelled: "Stop requests",
}

const PERIOD_BADGE: Record<PaymentRequest["status"], { label: string; style: StatusBadgeStyle }> = {
  pending: { label: "Unpaid", style: "pending" },
  fulfilled: { label: "Paid", style: "paid" },
  declined: { label: "Declined", style: "cancelled" },
  cancelled: { label: "Cancelled", style: "cancelled" },
}

/** Copy and share an unpaid period's link that a payer can also pay from Ethereum. */
function PeriodLinkSheet({
  url,
  amount,
  onClose,
}: {
  url: string
  amount: string
  onClose: () => void
}) {
  const { copied, copy, share } = useLinkSharing(url, "Payment request", `Pay ${amount}`)
  const phone = usePhoneLayout()
  return (
    <Modal variant="create" label="Payment link" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-share-modal__head">
          <span className="ww-share-modal__title">Payment link</span>
          <GradientText size={40} weight={700}>
            {amount}
          </GradientText>
        </div>
        <div className="ww-withdraw__warning" data-tone="warning" role="note">
          <span className="ww-withdraw__warning-head">Payments from Ethereum are public</span>
          <div className="ww-withdraw__warning-body">
            <p>
              Anyone with this link can pay it from zk.money or from an Ethereum wallet. A payment
              from Ethereum is public on Ethereum: anyone can see the amount and the address that
              paid.
            </p>
          </div>
        </div>
        <div className="ww-share-modal__buttons">
          <PrimaryGradientButton
            title={copied ? "Copied!" : "Copy link"}
            buttonStyle="dark"
            onClick={() => void copy()}
          />
          {phone && <PrimaryGradientButton title="Share" onClick={() => void share()} />}
        </div>
      </div>
    </Modal>
  )
}

/**
 * A recurring request and its payments. The payer subscribes, declines or pays each period; the
 * payee stops the requests or shares a period's link.
 */
export function RecurringRequestModal({
  series,
  periods,
  onClose,
}: {
  series: RecurringRequest
  periods: readonly PaymentRequest[]
  onClose: () => void
}) {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const [busy, setBusy] = useState<string>()
  const [link, setLink] = useState<{ url: string; amount: string }>()
  const [linkFailed, setLinkFailed] = useState(false)
  const view = recurringSeriesView(series, periods)
  const handle = `${view.contactTag}.zk.money`

  const run = async (key: string, task: () => Promise<unknown>) => {
    if (busy) return
    setBusy(key)
    try {
      await task()
    } catch (cause) {
      showReportableError(cause, `requests:recurring-${key}`)
    } finally {
      setBusy(undefined)
    }
  }

  const act = (action: SeriesAction) =>
    run(action, () => {
      if (action !== "resend") return answerSeriesById(series.id, action)
      const token = tokenService?.tokenAddress?.toString()
      return token ? announceSeriesById(series.id, token) : Promise.resolve(false)
    })

  const pay = (period: PeriodView) =>
    guard("send", () =>
      navigate(`/contacts/${encodeURIComponent(view.contactTag)}/send`, {
        state: {
          request: {
            id: period.id,
            tag: view.contactTag,
            amount: series.amount,
            note: series.note,
          },
        },
      }),
    )

  const shareLink = (period: PeriodView) =>
    run(`link-${period.id}`, async () => {
      setLinkFailed(false)
      if (!obsidionWallet || !contractService) return setLinkFailed(true)
      const url = await periodEthereumLink(period.id, obsidionWallet, contractService)
      if (url) setLink({ url, amount: view.amountLabel })
      else setLinkFailed(true)
    })

  if (link) return <PeriodLinkSheet {...link} onClose={() => setLink(undefined)} />

  return (
    <Modal variant="create" label="Recurring request" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-create-modal__head">
          <GradientInitialAvatar name={view.contactTag} size={64} />
          <div className="ww-share-modal__title">
            <GradientText size={24} weight={700}>
              {view.amountLabel} · {view.cadence}
            </GradientText>
            <span className="ww-request-contact__handle">
              {view.direction === "outgoing"
                ? `Requested from ${handle}`
                : `Requested by ${handle}`}
            </span>
          </div>
        </div>

        {view.direction === "incoming" && series.status === "pending" && (
          <p className="zkm-type-body-sm" style={{ margin: 0, color: "var(--text-secondary)" }}>
            Subscribing reminds you when each payment is due. You confirm every payment yourself,
            and each one is a private zk.money send. Nothing is taken from your balance
            automatically.
          </p>
        )}

        {view.actions.length > 0 && (
          <div className="ww-txd__actions">
            {view.actions.map((action) => (
              <PrimaryGradientButton
                key={action}
                title={busy === action ? `${ACTION_TITLE[action]}…` : ACTION_TITLE[action]}
                buttonStyle={action === "cancelled" || action === "declined" ? "dark" : undefined}
                isDisabled={!!busy}
                onClick={() => void act(action)}
              />
            ))}
          </div>
        )}

        <div className="ww-review-card">
          <ConfirmationSheetDetailRow label="Status" value={view.statusLabel} />
          <ConfirmationSheetDetailRow label="Repeats" value={view.cadence} />
          <ConfirmationSheetDetailRow label="Starts" value={view.startLabel} />
          <ConfirmationSheetDetailRow label="Length" value={view.lengthLabel} />
          {view.nextDueLabel && (
            <ConfirmationSheetDetailRow label="Next payment" value={view.nextDueLabel} />
          )}
          {series.note && <ConfirmationSheetDetailRow label="Note" value={series.note} />}
          {view.periods.length > 0 && (
            <ConfirmationSheetDetailRow
              label="Paid"
              value={`${view.paidCount} of ${view.periods.length} due`}
            />
          )}
        </div>

        {view.periods.length > 0 && (
          <div className="ww-review-card" aria-label="Payments">
            {view.periods.map((period) => (
              <ConfirmationSheetDetailRow
                key={period.id}
                label={`${period.dueLabel} · payment ${period.index + 1}`}
                value={
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <StatusBadge
                      label={PERIOD_BADGE[period.status].label}
                      badgeStyle={PERIOD_BADGE[period.status].style}
                    />
                    {period.status === "pending" && view.direction === "incoming" && (
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-activity__chip"
                        onClick={() => pay(period)}
                      >
                        Pay
                      </button>
                    )}
                    {period.linkable && (
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-activity__chip"
                        disabled={!!busy}
                        onClick={() => void shareLink(period)}
                      >
                        {busy === `link-${period.id}` ? "Preparing…" : "Share link"}
                      </button>
                    )}
                  </span>
                }
              />
            ))}
          </div>
        )}
        {linkFailed && (
          <p role="alert" className="zkm-field__error" style={{ margin: 0 }}>
            No payment address is ready yet. Try again in a minute.
          </p>
        )}
      </div>
    </Modal>
  )
}
