/**
 * Transaction detail modal — web's counterpart of mobile's activity TxDetail sheet: hero amount +
 * status pill, date and transaction-id rows (Aztec Scan link), and for creator paylink rows the
 * share section: link status, tap-to-copy claim URL, and Share (Web Share API only — hidden when
 * the browser has no share sheet). The link status starts from the stored row (front-core's
 * paylinkStatusFor) and refreshes against the chain on open — web runs no claim reconciler, so the
 * stored isClaimed flag only knows self-claims.
 */
import { useEffect, useMemo, useState } from "react"
import {
  PAYLINK_STATUS_LABEL,
  truncateMiddle,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type PaylinkStatusKind,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrlFor } from "../../features/contacts/contactChat"
import { viewLink, type SponsoredPaylinkDeps } from "../../features/paylink/sponsoredPaylink"
import { useCopy } from "../hooks"
import { linkFragmentOf, mergePaylinkLiveStatus, type ActivityRowView } from "./activityView"

const PAYLINK_BADGE_STYLE: Record<PaylinkStatusKind, StatusBadgeStyle> = {
  awaitingClaim: "awaitingClaim",
  claimed: "pending",
  refunded: "pending",
  migrated: "pending",
  expired: "cancelled",
}

const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function"

export function TxDetailModal({ row, onClose }: { row: ActivityRowView; onClose: () => void }) {
  const { copied, copy } = useCopy()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()

  const deps: SponsoredPaylinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && obsidionAccount && tokenService && teeSigner && contractService
        ? {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
            teeSigner,
          }
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, teeSigner, contractService],
  )

  const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
  const [linkStatus, setLinkStatus] = useState(row.paylinkStatus)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    const rowStatus = row.paylinkStatus
    if (!deps || !fragment || !rowStatus) return
    let cancelled = false
    setChecking(true)
    viewLink(deps, fragment)
      .then((l) => !cancelled && setLinkStatus(mergePaylinkLiveStatus(rowStatus, l.status)))
      // Transport failure — the row-derived status stands.
      .catch(() => {})
      .finally(() => !cancelled && setChecking(false))
    return () => {
      cancelled = true
    }
  }, [deps, fragment, row.paylinkStatus])

  const config = getConfig()
  const explorerUrl = row.txHash ? l2TxUrlFor(config.network, config.nodeUrl)(row.txHash) : null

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
            {row.counterparty}
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{row.amount}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge
              label={row.statusLabel ?? "Completed"}
              badgeStyle={
                row.statusLabel === "Failed"
                  ? "failed"
                  : row.statusLabel === "Pending"
                  ? "pending"
                  : "awaitingClaim"
              }
            />
          </div>
        </div>

        <ConfirmationSheetDetailRow label="Date" value={row.timestamp} />
        <ConfirmationSheetDetailRow
          label="Transaction ID"
          value={
            explorerUrl && row.txHash ? (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--text-primary)" }}
              >
                {truncateMiddle(row.txHash, 12)}
              </a>
            ) : (
              "Pending"
            )
          }
        />

        {row.paylink && fragment && linkStatus && (
          <>
            <ConfirmationSheetDetailRow
              label="Link status"
              value={
                <StatusBadge
                  label={checking ? "Checking…" : PAYLINK_STATUS_LABEL[linkStatus]}
                  badgeStyle={PAYLINK_BADGE_STYLE[linkStatus]}
                />
              }
            />
            <div style={{ marginTop: 16 }}>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable"
                style={{ width: "100%", display: "block", textAlign: "inherit" }}
                aria-label="Copy payment link"
                onClick={() => void copy(row.paylink!)}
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
                      {row.paylink}
                    </span>
                    <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
                  </div>
                </GlassRowCard>
              </button>
            </div>
            <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
              <PrimaryGradientButton
                title={copied ? "Copied!" : "Copy link"}
                onClick={() => void copy(row.paylink!)}
              />
              {canShare && (
                <PrimaryGradientButton
                  title="Share"
                  buttonStyle="dark"
                  onClick={() => {
                    void navigator.share({ url: row.paylink! }).catch(() => {})
                  }}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
