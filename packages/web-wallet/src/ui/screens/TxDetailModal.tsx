/**
 * Transaction detail modal — web's counterpart of mobile's activity TxDetail sheet: hero amount +
 * status pill, date and transaction-id rows (Aztec Scan link), and for creator paylink rows the
 * share section: tap-to-copy claim URL and Share (Web Share API only — hidden when the browser has
 * no share sheet).
 *
 * On a creator paylink row the status pill is the link's own lifecycle, in the words the feed row
 * uses. It starts from the stored row (front-core's paylinkStatusFor) and refreshes against the
 * chain on open — web runs no claim reconciler, so the stored isClaimed flag only knows self-claims.
 *
 * A creator row whose escrow is still spendable also carries its recovery: "Reclaim funds" for an
 * expired email link, "Cancel link" for a direct one inside its window (`creatorLinkActions.ts`).
 * The gate reads the refreshed status, so a link the refresh shows claimed offers neither, and stays
 * inert while that refresh is in flight.
 */
import { useEffect, useState } from "react"
import { truncateMiddle, type PaylinkStatusKind } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  PrimaryGradientButton,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import {
  creatorLinkAction,
  type CreatorLinkAction,
} from "../../features/paylink/creatorLinkActions"
import { LinkRecoverModal } from "../../features/paylink/LinkRecoverModal"
import { viewLink } from "../../features/paylink/sponsoredPaylink"
import { usePaylinkDeps } from "../../features/paylink/usePaylinkDeps"
import { HashRow } from "../detailRows"
import { useCopy } from "../hooks"
import {
  activityStatusLabel,
  linkFragmentOf,
  mergePaylinkLiveStatus,
  type ActivityRowView,
} from "./activityView"

// Styles match the feed row's STATUS_STYLE for the same labels, so one state never wears two colors.
const PAYLINK_BADGE_STYLE: Record<PaylinkStatusKind, StatusBadgeStyle> = {
  awaitingClaim: "awaitingClaim",
  claimed: "pending",
  refunded: "cancelled",
  migrated: "pending",
  expired: "failed",
}

const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function"

export function TxDetailModal({ row, onClose }: { row: ActivityRowView; onClose: () => void }) {
  const { copied, copy } = useCopy()
  const deps = usePaylinkDeps()

  const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
  const [linkStatus, setLinkStatus] = useState(row.paylinkStatus)
  const [checking, setChecking] = useState(false)
  const [chainNow, setChainNow] = useState<number>()
  // Captured at the tap, so the sheet survives the status refreshing under it.
  const [recovering, setRecovering] = useState<CreatorLinkAction | null>(null)

  useEffect(() => {
    const rowStatus = row.paylinkStatus
    if (!deps || !fragment || !rowStatus) return
    let cancelled = false
    setChecking(true)
    // The claim window is defined in chain time (the contract checks block time at inclusion), so
    // the recovery gate prefers the tip and falls back to the wall clock only while it is unread.
    void Promise.resolve(deps.wallet.node?.getBlock("latest" as never))
      .then((b) => !cancelled && b && setChainNow(Number(b.header.globalVariables.timestamp)))
      .catch(() => {})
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
  const explorerUrl = row.txHash ? l2TxUrl(config.network, config.nodeUrl, row.txHash) : null
  // A refund has no row of its own, so the link's own row is where its transaction is readable.
  const refundUrl = row.refundTxHash
    ? l2TxUrl(config.network, config.nodeUrl, row.refundTxHash)
    : null
  // The hero badge is the feed row's badge, derived through the same function off the same words —
  // the refresh only sharpens which link status goes in, so the two can never read differently. An
  // expired link is awaiting its reclaim, and says so here as it does in the feed.
  const heroLabel = activityStatusLabel(row.status, linkStatus) ?? "Completed"
  const heroBadgeStyle: StatusBadgeStyle =
    heroLabel === "Failed"
      ? "failed"
      : heroLabel === "Pending"
      ? "pending"
      : linkStatus
      ? PAYLINK_BADGE_STYLE[linkStatus]
      : "awaitingClaim"

  const recovery =
    row.paylinkRow && linkStatus
      ? creatorLinkAction(row.paylinkRow, {
          nowSec: chainNow ?? Math.floor(Date.now() / 1000),
          liveStatus: linkStatus,
          account: deps?.account.getAddress().toString(),
        })
      : null

  if (recovering && fragment && row.paylinkRow) {
    const token = row.paylinkRow.token
    return (
      <LinkRecoverModal
        action={recovering}
        deps={deps}
        fragment={fragment}
        amount={token ? `${token.amount} ${token.symbol}` : row.amount}
        createdMs={row.timestampMs}
        untilClaimableSec={row.paylinkRow.untilClaimable}
        tokenAddress={row.paylinkRow.tokenAddress}
        onClose={onClose}
      />
    )
  }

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
            <StatusBadge label={heroLabel} badgeStyle={heroBadgeStyle} />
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

        {row.refundTxHash && (
          <HashRow label="Refund" hash={row.refundTxHash} url={refundUrl ?? undefined} />
        )}

        {row.paylink && fragment && linkStatus && (
          <>
            <CopyableLinkRow
              url={row.paylink}
              copied={copied}
              ariaLabel="Copy payment link"
              style={{ marginTop: 16 }}
              onCopy={() => void copy(row.paylink!)}
            />
            <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
              {recovery && (
                <PrimaryGradientButton
                  title={recovery === "reclaim" ? "Reclaim funds" : "Cancel link"}
                  isDisabled={checking}
                  onClick={() => setRecovering(recovery)}
                />
              )}
              <PrimaryGradientButton
                title={copied ? "Copied!" : "Copy link"}
                buttonStyle={recovery ? "dark" : undefined}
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
