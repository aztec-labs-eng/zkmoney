import { renderSVG } from "uqr"
import { formatUnits } from "viem"
import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import { Card, Icon } from "@obsidion/web-ds"
import { useCopy } from "../../../ui/hooks"

export interface RegistrationDepositPanelProps {
  /** The registration SIPA a sender funds to register the name. */
  address: string
  /** `AccountRegistry.REGISTRATION_MIN`, in the fee token's base units. */
  minimum: bigint
  /** `AccountRegistry.REGISTRATION_FEE`, in the fee token's base units; waived when `free`. */
  fee: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** A campaign fee waiver was granted (registration-fee.md Campaign: Free names). */
  free: boolean
  /** Unix seconds from the fresh NameClaim. Absent on a reload — the claim isn't persisted, only
   *  re-requestable, so a resumed session shows the address without a deadline. */
  deadline?: string
  /** `record.phase === "funded"`: the deposit already landed and the sweep is pending. */
  funded: boolean
}

/**
 * The campaign deposit reveal (registration-fee.md Campaign): the derived deposit address, its QR,
 * and the minimum/fee terms — reserve, free-name, and instant-access are all this same data shown
 * differently. Renders inside the onboarding "pending" step, which already owns the retry/status/
 * start-over controls around it.
 */
export function RegistrationDepositPanel({
  address,
  minimum,
  fee,
  tokenSymbol,
  tokenDecimals,
  free,
  deadline,
  funded,
}: RegistrationDepositPanelProps) {
  const { copied, copy } = useCopy()

  if (funded) {
    return (
      <div className="ww-deposit-panel ww-deposit-panel--funded">
        <Icon name="check-circle" size={20} color="var(--accent-green)" />
        <span>Deposit detected. Confirming your name.</span>
      </div>
    )
  }

  const minLabel = minimum > 0n ? `${formatUnits(minimum, tokenDecimals)} ${tokenSymbol}` : null
  const feeLabel = fee > 0n ? `${formatUnits(fee, tokenDecimals)} ${tokenSymbol}` : null
  const deadlineMs = deadline ? Number(deadline) * 1000 : undefined

  return (
    <div className="ww-deposit-panel">
      <p className="ww-deposit-panel__lede">
        {free
          ? "Send your deposit to reserve this name. The fee is waived."
          : "Send your deposit to reserve this name."}
      </p>

      <Card radius={16} padding={12} style={{ alignSelf: "center" }}>
        <div
          aria-label="Registration deposit QR code"
          style={{ width: 150, height: 150, borderRadius: 10, overflow: "hidden" }}
          dangerouslySetInnerHTML={{ __html: renderSVG(address) }}
        />
      </Card>

      <Card radius={12} padding="10px 14px">
        <div
          style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
          onClick={() => copy(address)}
          role="button"
        >
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: 13,
              fontFamily: "monospace",
            }}
          >
            {address}
          </span>
          <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
        </div>
      </Card>

      <div className="ww-invite-field" style={{ margin: 0 }}>
        <span className="ww-invite-field__label">Minimum deposit</span>
        <div className="ww-invite-field__input">
          <span style={{ color: "var(--text-primary)" }}>
            {minLabel ?? "No minimum on this network"}
          </span>
        </div>
      </div>

      {(feeLabel || free) && (
        <div className="ww-invite-field" style={{ margin: 0 }}>
          <span className="ww-invite-field__label">Registration fee</span>
          <div className="ww-invite-field__input">
            <span style={{ color: free ? "var(--accent-green)" : "var(--text-primary)" }}>
              {free ? "Waived" : feeLabel}
            </span>
          </div>
        </div>
      )}

      {deadlineMs !== undefined && (
        <div className="ww-invite-field" style={{ margin: 0 }}>
          <span className="ww-invite-field__label">Reserved until</span>
          <div className="ww-invite-field__input">
            <span style={{ color: "var(--text-primary)" }}>
              {formatDateLabel(deadlineMs)}, {formatTimeLabel(deadlineMs)}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
