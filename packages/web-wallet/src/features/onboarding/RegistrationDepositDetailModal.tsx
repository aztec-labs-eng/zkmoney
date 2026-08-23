import { truncateMiddle, type PendingRegistrationRecord } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { whenLabel } from "../../ui/detailRows"
import type { RegistrationTerms } from "./registrationTerms"

/** Where the registration stands once a deposit is at the address, in the feed's words. */
export function registrationDepositStatus(record: PendingRegistrationRecord): {
  label: string
  badge: StatusBadgeStyle
} {
  if (record.sweptAt !== undefined) return { label: "Confirming on-chain", badge: "pending" }
  if (record.phase === "funded" || record.fundedAt !== undefined) {
    return { label: `Registering @${record.tag}`, badge: "pending" }
  }
  return { label: "Deposit received, waiting for the sweep", badge: "pending" }
}

/**
 * Registration-deposit detail, the registration counterpart of DepositDetailModal: the amount and
 * where the registration stands, over the name, the address and the terms the claim carried.
 */
export function RegistrationDepositDetailModal({
  record,
  terms,
  amount,
  feeLabel,
  onOpenRegistration,
  onClose,
}: {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  /** Headline figure, as the feed row shows it. */
  amount: string
  /** The fee the deposit covers, or "Waived". */
  feeLabel: string
  /** Back to the registration screen; offered only while the address still needs funds. */
  onOpenRegistration?: () => void
  onClose: () => void
}) {
  const status = registrationDepositStatus(record)
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
            Registration deposit
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{amount}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge label={status.label} badgeStyle={status.badge} />
          </div>
        </div>
        <ConfirmationSheetDetailRow label="Name" value={`${record.tag}.zk.money`} />
        <ConfirmationSheetDetailRow label="Started" value={whenLabel(record.startTime)} />
        {record.fundedAt !== undefined && (
          <ConfirmationSheetDetailRow label="Deposit seen" value={whenLabel(record.fundedAt)} />
        )}
        {record.sweptAt !== undefined && (
          <ConfirmationSheetDetailRow label="Swept" value={whenLabel(record.sweptAt)} />
        )}
        <ConfirmationSheetDetailRow label="Registration fee" value={feeLabel} />
        {terms && terms.deadline > 0 && (
          <ConfirmationSheetDetailRow
            label="Reserved until"
            value={whenLabel(terms.deadline * 1000)}
          />
        )}
        <ConfirmationSheetDetailRow
          label="Deposit address"
          value={truncateMiddle(record.sipaAddress, 12)}
        />
        <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
          The sweep registers the name and bridges what is left after the fee into this wallet.
        </p>
        {onOpenRegistration && (
          <div style={{ marginTop: 16 }}>
            <PrimaryGradientButton title="Show deposit address" onClick={onOpenRegistration} />
          </div>
        )}
      </div>
    </div>
  )
}
