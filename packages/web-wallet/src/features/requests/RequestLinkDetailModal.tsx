import { buildRequestShareUrl, type PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  PrimaryGradientButton,
  StatusBadge,
  StatusPill,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { requestAmountLabel } from "../../ui/format"
import { useRequestLinkSharing } from "./useRequestLinkSharing"

/** Re-share detail for a persisted outgoing request-link row opened from an activity feed. */
export function RequestLinkDetailModal({
  request,
  requesterTag,
  payer,
  onClose,
}: {
  request: PaymentRequest
  requesterTag: string
  payer?: { displayName: string }
  onClose: () => void
}) {
  const url = buildRequestShareUrl(request, requesterTag, location.origin)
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
          <div style={{ fontSize: 36, fontWeight: 700 }}>{requestAmountLabel(request.amount)}</div>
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
        {request.status === "fulfilled" && payer && (
          <ConfirmationSheetDetailRow label="Paid by" value={payer.displayName} />
        )}
        {request.expiresAt && (
          <ConfirmationSheetDetailRow
            label="Expires"
            value={new Date(request.expiresAt).toLocaleString()}
          />
        )}

        {request.status !== "fulfilled" &&
          (url ? (
            <>
              <CopyableLinkRow
                url={url}
                copied={copied}
                ariaLabel="Copy request link"
                style={{ marginTop: 16 }}
                onCopy={() => void copy()}
              />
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
