/**
 * Transaction detail sheet, opened from a Home / Activity row or a contact-chat bubble. Two layouts
 * off the same row:
 * - contact: avatar + Received / Sent + the contact's handle, then Type / Amount / Note / Date /
 *   Tx Hash / Status. `contactChat` adds the "See all N transactions" CTA that jumps to the chat —
 *   only from Home / Activity; inside the chat the CTA is Close.
 * - plain: Received / Sent pill over the hero amount, then Date / Amount / Tx Hash / Status.
 * The explorer is reachable only through the Tx Hash row's link.
 *
 * On a creator paylink row the Status row is the link's own lifecycle, in the words the feed row
 * uses. It starts from the stored row (front-core's paylinkStatusFor) and refreshes against the
 * chain on open — web runs no claim reconciler, so the stored isClaimed flag only knows self-claims.
 * Such a row also carries the claim URL (copy / share) and, while its escrow is still spendable, its
 * recovery: "Reclaim funds" for an expired email link, "Cancel link" for a direct one inside its
 * window (`creatorLinkActions.ts`). The gate reads the refreshed status, so a link the refresh shows
 * claimed offers neither, and stays inert while that refresh is in flight.
 */
import { useEffect, useState } from "react"
import {
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  GradientInitialAvatar,
  GradientText,
  Icon,
  PrimaryGradientButton,
  avatarColors,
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
import { shortAddr } from "../format"
import { useCopy } from "../hooks"
import { Modal } from "../Modal"
import {
  activityStatusLabel,
  linkFragmentOf,
  mergePaylinkLiveStatus,
  type ActivityRowView,
} from "./activityView"

const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function"

const STATUS_STYLE: Record<string, { icon: string; color: string }> = {
  Pending: { icon: "clock", color: "#eed04e" },
  Unclaimed: { icon: "clock", color: "#eed04e" },
  Failed: { icon: "x", color: "#fe708b" },
  Expired: { icon: "x", color: "#fe708b" },
  Refunded: { icon: "x", color: "#fe708b" },
}
const SETTLED_STYLE = { icon: "check-circle", color: "#2ecc71" }

export function TxDetailModal({
  row,
  note,
  contactChat,
  onClose,
}: {
  row: ActivityRowView
  /** Memo shown on the contact layout (the transfer's, or the fulfilled request's). */
  note?: string
  /** Offered from Home / Activity only: the contact's transaction count and the jump to its chat. */
  contactChat?: { count: number; open: () => void }
  onClose: () => void
}) {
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
  const txUrl = (hash: string) => l2TxUrl(config.network, config.nodeUrl, hash)
  // The Status row is the feed row's badge, derived through the same function off the same words —
  // the refresh only sharpens which link status goes in, so the two can never read differently.
  const statusLabel = activityStatusLabel(row.status, linkStatus) ?? "Completed"
  const statusStyle = STATUS_STYLE[statusLabel] ?? SETTLED_STYLE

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
        onClose={onClose}
      />
    )
  }

  const outgoing = row.amount.trim().startsWith("-")
  const verb = outgoing ? "Sent" : "Received"
  const amount = row.amount.replace(/^[+-]/, "")
  const contact = row.contact

  const hashRow = (label: string, hash: string | undefined) => (
    <ConfirmationSheetDetailRow
      label={label}
      value={
        hash ? (
          <a
            className="ww-request-detail__hash"
            href={txUrl(hash)}
            target="_blank"
            rel="noreferrer"
            aria-label={`${label} on the explorer`}
          >
            {shortAddr(hash)}
            <Icon name="share-box" size={16} color="currentColor" />
          </a>
        ) : (
          <span className="ww-request-detail__hash">
            --
            <Icon name="share-box" size={16} color="currentColor" />
          </span>
        )
      }
    />
  )

  return (
    <Modal variant="create" label={`${verb} ${amount}`} onClose={onClose}>
      <div className="ww-create-modal__body">
        {contact ? (
          <div className="ww-create-modal__head">
            <GradientInitialAvatar
              name={contact.name}
              colors={avatarColors(contact.id)}
              size={64}
            />
            <div className="ww-share-modal__title">
              <GradientText size={24} weight={700}>
                {verb}
              </GradientText>
              <span className="ww-request-contact__handle">
                {contact.tag ? `${contact.tag}.zk.money` : contact.name}
              </span>
            </div>
          </div>
        ) : (
          <div className="ww-tx-detail__hero">
            <span className="ww-bubble__pill">
              {verb}
              <Icon name={outgoing ? "forward" : "reply"} size={12} color="currentColor" />
            </span>
            <span className="ww-tx-detail__amount">{amount}</span>
          </div>
        )}

        <div className="ww-review-card">
          {contact && (
            <ConfirmationSheetDetailRow label="Type" value={outgoing ? "Send" : "Receive"} />
          )}
          {!contact && <ConfirmationSheetDetailRow label="Date" value={row.timestamp} />}
          <ConfirmationSheetDetailRow label="Amount" value={amount} />
          {contact && note && <ConfirmationSheetDetailRow label="Note" value={note} />}
          {contact && <ConfirmationSheetDetailRow label="Date" value={row.timestamp} />}
          {hashRow("Tx Hash", row.txHash)}
          {row.refundTxHash && hashRow("Refund", row.refundTxHash)}
          <div className="ww-review-card__divider" />
          <ConfirmationSheetDetailRow
            label="Status"
            value={
              <span
                className="ww-request-detail__status"
                data-testid="tx-status"
                style={{ color: statusStyle.color }}
              >
                <Icon name={statusStyle.icon} size={16} color="currentColor" />
                {statusLabel}
              </span>
            }
          />
        </div>

        {row.paylink && fragment && linkStatus && (
          <>
            <CopyableLinkRow
              url={row.paylink}
              copied={copied}
              ariaLabel="Copy payment link"
              onCopy={() => void copy(row.paylink!)}
            />
            <div className="ww-tx-detail__link-actions">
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

        <div className="ww-tx-detail__cta">
          {contact && contactChat ? (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-glass-pill"
              onClick={contactChat.open}
            >
              See all {contactChat.count} transaction{contactChat.count === 1 ? "" : "s"}
            </button>
          ) : (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-glass-pill"
              onClick={onClose}
            >
              Close
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
