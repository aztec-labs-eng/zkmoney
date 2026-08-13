import {
  buildRequestShareUrl,
  paylinkLandingBaseUrl,
  type PaymentRequest,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
  StatusPill,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { useRequestLinkSharing } from "./useRequestLinkSharing"

function formatAmount(request: PaymentRequest): string {
  return request.amount > 0 ? `$${request.amount.toFixed(2)} ${request.asset}` : "Any amount"
}

/** Re-share detail for a persisted outgoing request-link row opened from an activity feed. */
export function RequestLinkDetailModal({
  request,
  requesterTag,
  onClose,
}: {
  request: PaymentRequest
  requesterTag: string
  onClose: () => void
}) {
  const url = buildRequestShareUrl(
    request,
    requesterTag,
    paylinkLandingBaseUrl(getConfig().network),
  )
  const { copied, copy, share } = useRequestLinkSharing(url ?? undefined)

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal" onClick={(event) => event.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
            Request link
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{formatAmount(request)}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            {request.status === "fulfilled" ? (
              <StatusPill label="Paid" icon="check-seal" iconColor="var(--accent-green)" />
            ) : (
              <StatusBadge label="Pending" badgeStyle="pending" />
            )}
          </div>
        </div>

        <ConfirmationSheetDetailRow
          label="Created"
          value={new Date(request.createdAt).toLocaleString()}
        />
        {request.note && <ConfirmationSheetDetailRow label="Note" value={request.note} />}
        {request.expiresAt && (
          <ConfirmationSheetDetailRow
            label="Expires"
            value={new Date(request.expiresAt).toLocaleString()}
          />
        )}

        {request.status !== "fulfilled" &&
          (url ? (
            <>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable"
                style={{ width: "100%", display: "block", textAlign: "inherit", marginTop: 16 }}
                aria-label="Copy request link"
                onClick={() => void copy()}
              >
                <GlassRowCard>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <Icon name="link" size={18} color="var(--text-secondary)" />
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontSize: 13,
                      }}
                    >
                      {url}
                    </span>
                    <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
                  </div>
                </GlassRowCard>
              </button>
              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
                <PrimaryGradientButton title="Share link" onClick={() => void share()} />
                <PrimaryGradientButton
                  title={copied ? "Copied!" : "Copy link"}
                  buttonStyle="dark"
                  onClick={() => void copy()}
                />
              </div>
            </>
          ) : (
            <div style={{ marginTop: 16, color: "var(--text-secondary)", fontSize: 13 }}>
              This older request cannot be shared again.
            </div>
          ))}
      </div>
    </div>
  )
}
