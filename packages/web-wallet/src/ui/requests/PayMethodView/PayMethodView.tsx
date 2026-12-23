/**
 * A requester's way to be paid outside zk.money, as the payer opens it: who is paid and how much over
 * the way's details, each with its copy button, then the app's own page where it has one, and
 * "I’ve sent it" where the requester hears of it.
 */
import type { ReactNode } from "react"
import { useStore } from "@obsidion/front-core/react"
import { DetailRows, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { writeClipboard } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { openCopyFlow } from "@obsidion/wallet-features/flows/copyFlow"
import type { MethodDetail, MethodPage } from "@obsidion/wallet-features/flows/requests/payMethods"
import { noVoucherCopy } from "@obsidion/wallet-features/flows/requests/requestReports"
import copy from "@obsidion/wallet-features/requests/payMethods.copy"
import styles from "./PayMethodView.module.css"

export function PayMethodView({
  mark,
  amount,
  shown,
  tag,
  onBack,
  report,
}: {
  /** The avatar or badge over the title. */
  mark: ReactNode
  /** What the payer pays, shown; none for any amount. */
  amount?: string
  shown: MethodPage
  tag: string
  onBack: () => void
  /**
   * Telling the requester it was sent: whether it is sending, why the last try failed, the send, and
   * whether the requester confirms it, as on a split share, rather than it reading paid at once.
   */
  report?: { sending: boolean; failed?: { error: unknown }; send: () => void; confirms?: boolean }
}) {
  const open = shown.open
  return (
    <>
      <span className="ww-invite__back">
        <TopNavIconButton
          variant="sheet"
          icon="arrow-left"
          ariaLabel={copy.back}
          onClick={onBack}
        />
      </span>
      {mark}
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">{shown.title}</span>
        {amount && <span className="ww-paylink-summary__amount">{amount}</span>}
        <span className="ww-paylink-summary__note">{shown.how}</span>
      </div>
      <Details details={shown.details} />
      {report?.failed && (
        <p className="ww-invite-modal-error" role="alert">
          {noVoucherCopy(report.failed.error, tag) ?? errorMessage(report.failed.error)}
        </p>
      )}
      {(report || open) && (
        <div className="ww-claim-modal__actions">
          {report && (
            <PrimaryGradientButton
              title={copy.method.sent}
              {...(open && { buttonStyle: "secondary" as const })}
              isLoading={report.sending}
              isDisabled={report.sending}
              onClick={report.send}
            />
          )}
          {open && (
            <PrimaryGradientButton
              title={open.label}
              trailingIcon="arrow-up-right"
              onClick={() => window.open(open.href, "_blank", "noopener,noreferrer")}
            />
          )}
        </div>
      )}
      {report?.confirms && (
        <p className="ww-invite-modal-foot">{fmt(copy.method.confirms, { tag })}</p>
      )}
    </>
  )
}

/** Each detail, with its copy button where it has something to copy. */
function Details({ details }: { details: readonly MethodDetail[] }) {
  const { page } = useSession()
  const copying = useScreenFlow(page, () => openCopyFlow({ clock: page, write: writeClipboard }))
  const copied = useStore(copying.state, (s) => s.copied?.key)
  return (
    <DetailRows
      rows={details.map(({ label, shown, value }) => ({
        label,
        value: shown,
        trailing: value !== undefined && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${styles.copy}`}
            aria-label={fmt(copy.copy, { label })}
            onClick={() => copying.copy(label, value)}
          >
            <Icon
              name={copied === label ? "check" : "copy"}
              size={18}
              color={copied === label ? "var(--accent-green)" : "var(--text-secondary)"}
            />
          </button>
        ),
      }))}
    />
  )
}
