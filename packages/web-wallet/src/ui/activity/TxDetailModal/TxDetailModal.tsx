/**
 * Transaction detail modal: counterparty
 * avatar, Type / Amount / Note / Date / Tx hash (Aztec Scan link) / Status card, and for creator
 * paylink rows the share section: tap-to-copy claim URL and Share (Web Share API only — hidden when
 * the browser has no share sheet).
 *
 * On a creator paylink row the status is the link's own lifecycle, in the words the feed row uses,
 * read from the stored row (front-core's paylinkStatusFor). Opening the sheet wakes the session's
 * claim sweep, whose flip updates the feed row and this sheet together.
 *
 * A creator paylink row whose escrow is still spendable also carries its recovery: "Cancel link"
 * during the grace window, "Reclaim funds" once the claim window has closed (`creatorLinkActions.ts`).
 * The gate reads the stored status, so a link the sweep shows claimed offers neither, and stays
 * inert while a woken sweep is in flight. What the sheet offers is front-core's `paylinkRowView`, as
 * on the feed row: an unsettled create or a refund in flight offers no recovery.
 */
import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  bestEffort,
  operationIndex,
  paylinkRowView,
  type PaylinkRowState,
  withOperation,
} from "@obsidion/front-core"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import { PAYLINK_ROW_STATUS } from "@obsidion/wallet-features/paylink/paylinkRow"
import { useStore } from "@obsidion/front-core/react"
import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
  avatarColors,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { PayModalChrome } from "../../parts/PayModalChrome"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { Modal } from "../../parts/Modal"
import { usdFigure } from "../../parts/format"
import { useL2TxUrl } from "../useL2TxUrl"
import { useBalanceMovingPause } from "@obsidion/wallet-features/flows/backupPasskey/useBalanceMovingPause"
import {
  creatorLinkAction,
  isOtherRollupLink,
  madeByPrevious,
  signUpLinkAction,
  type CreatorLinkAction,
} from "@obsidion/front-core"
import { usePreviousCreator } from "@obsidion/wallet-features/flows/backupPasskey/usePreviousCreator"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import { LinkRecoverModal } from "../../paylink/LinkRecoverModal"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { usePaylinkDeps } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { useTabLine } from "@obsidion/wallet-features/flows/operations/useOperations"
import { HashRow } from "../../parts/detailRows"
import { useCopy } from "../../parts/hooks"
import { linkFragmentOf } from "@obsidion/wallet-features/flows/shortLinks"
import type { ActivityRowView } from "../../parts/activityView"
import { StatusWithReason } from "../../parts/DepositStatusValue"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import copy from "./TxDetailModal.copy"

// Styles match the feed row's STATUS_STYLE for the same labels, so one state never wears two colors.
const PAYLINK_BADGE_STYLE: Record<PaylinkRowState, StatusBadgeStyle> = {
  pending: "pending",
  failed: "failed",
  cancelling: "pending",
  reclaiming: "pending",
  cancelled: "cancelled",
  reclaimed: "cancelled",
  awaitingClaim: "awaitingClaim",
  claimed: "paid",
  refunded: "cancelled",
  migrated: "pending",
  expired: "failed",
}

const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function"

function expiryLabel(untilSec: number | undefined, nowSec: number): string {
  if (untilSec == null) return copy.expiry.none
  const days = Math.ceil((untilSec - nowSec) / 86400)
  if (days <= 0) return copy.expiry.expired
  return fmt(days === 1 ? copy.expiry.day : copy.expiry.days, { days: String(days) })
}

export function TxDetailModal({
  row,
  note: noteProp,
  notice,
  onClose,
}: {
  row: ActivityRowView
  /** Memo override — the chat passes the fulfilled request's note when the transfer has none. */
  note?: string
  /** Full text of the notification that opened this detail. */
  notice?: string
  onClose: () => void
}) {
  const { copied, copy: copyText } = useCopy(useSession().page)
  const phone = usePhoneLayout()
  const navigate = useNavigate()
  const pathname = useLocation().pathname
  const deps = usePaylinkDeps(useSession())
  const session = useSession()
  const networkId = useStore(session.page.networkId)
  const accountAddress = useStore(session.identity, (i) => i.value?.address)
  const previousCreator = usePreviousCreator(session)
  const checking = useStore(session.paylinkSweep.checking)
  const linkTabLine = useTabLine(session, row.paylinkRow?.operationId)
  const pauseForMove = useBalanceMovingPause(session)

  const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
  const linkStatus = row.paylinkStatus
  // Paylink windows are chain timestamps: the recovery on offer must flip as the tip crosses
  // them while the sheet is open, and stays withheld until the tip has been read.
  const chainNow = usePolledChainSeconds(session, !!deps)
  const now = useStore(session.page.wallClock)
  const ops = useStore(session.operations.view).records
  // Captured at the tap: the sheet follows its row, and a refund scrubs that row's link as it
  // lands, so the recovery modal must not depend on what the row carries afterwards.
  const [recovering, setRecovering] = useState<{
    action: CreatorLinkAction
    fragment: string
    paylinkRow: NonNullable<ActivityRowView["paylinkRow"]>
    amount: string
    createdMs: number
    previous: boolean
  } | null>(null)

  const l2TxUrl = useL2TxUrl(row.networkId)
  const explorerUrl = row.txHash && l2TxUrl ? l2TxUrl(row.txHash) : null
  // A refund has no row of its own, so the link's own row is where its transaction is readable.
  const refundUrl = row.refundTxHash && l2TxUrl ? l2TxUrl(row.refundTxHash) : null
  const gate =
    row.paylinkRow && linkStatus && chainNow != null
      ? {
          nowSec: chainNow,
          liveStatus: linkStatus,
          account: deps && accountAddress,
          previous: previousCreator,
        }
      : undefined
  const offer = gate ? creatorLinkAction(row.paylinkRow!, row.status, gate) : null
  // A link the previous account made, which this session can't sign for, says why in its place.
  const signUpOffer = gate && !offer ? signUpLinkAction(row.paylinkRow!, row.status, gate) : null
  // The feed row's view, re-derived off the link status and the polled chain tip, so the two can
  // never read differently.
  const linkView = row.paylinkRow
    ? paylinkRowView(row.paylinkRow, {
        status: row.status,
        create: true,
        linkStatus,
        offer: offer ?? signUpOffer,
        refundStatus: row.refundStatus,
        // A refund that began here, before the link holds its hash.
        refundStarting: !!withOperation(row.paylinkRow, operationIndex(ops)).refunding,
        retired: isOtherRollupLink(row.paylinkRow, networkId),
        nowSec: chainNow ?? Math.floor(now / 1000),
      })
    : undefined
  const state = linkView?.state
  const statusLabel = state ? PAYLINK_ROW_STATUS[state] : copy.badge.completed
  const paylinkBadgeStyle: StatusBadgeStyle = state ? PAYLINK_BADGE_STYLE[state] : "awaitingClaim"
  const recovery = offer ? linkView?.recovery ?? null : null
  const signUpOnly = signUpOffer ? linkView?.recovery ?? null : null

  if (recovering) {
    return (
      <LinkRecoverModal
        action={recovering.action}
        deps={deps}
        fragment={recovering.fragment}
        amount={recovering.amount}
        createdMs={recovering.createdMs}
        untilClaimableSec={recovering.paylinkRow.untilClaimable}
        refundableUntilSec={recovering.paylinkRow.refundableUntil}
        previous={recovering.previous}
        onClose={onClose}
      />
    )
  }

  const outgoing = row.amount.trim().startsWith("-")
  const pending = row.status === "pending"
  const type = outgoing ? copy.type.send : copy.type.receive
  // Only a settled transfer reads as done ("Sent" / "Received"); a pending or failed one keeps the action's name.
  const title = row.paylink
    ? row.counterparty
    : row.status === "success"
    ? outgoing
      ? copy.title.sent
      : copy.title.received
    : type
  const avatarName = row.contact?.name ?? row.counterparty
  // The counterparty's chat is where all of that user's transactions live; an unsaved tag opens it
  // unsaved.
  const contactId = row.contact?.id ?? row.counterpartyTag
  const contactPath =
    contactId && !row.paylink ? `/contacts/${encodeURIComponent(contactId)}` : null
  const openContact =
    contactPath && pathname !== contactPath
      ? () => {
          onClose()
          navigate(contactPath)
        }
      : undefined
  const subtitle = row.contact?.tag
    ? fmt(copy.subtitle, { tag: row.contact.tag.replace(/^@/, "") })
    : row.counterparty

  const isLink = !!(row.paylink && fragment && linkStatus)
  // An unsettled create is not a send yet.
  const linkTitle = row.status === "success" ? copy.linkTitle.sent : copy.linkTitle.unsettled
  const nowSec = chainNow ?? Math.floor(now / 1000)
  const amountFace = row.amount.replace(/^[+-]/, "")
  const note = noteProp ?? row.note
  const hashLink =
    explorerUrl && row.txHash ? (
      <a className="ww-txd__hash" href={explorerUrl} target="_blank" rel="noreferrer">
        {truncateMiddle(row.txHash, 12)}
        <Icon name="share-box" size={14} color="currentColor" />
      </a>
    ) : (
      copy.noValue
    )

  const badge = linkStatus ? (
    <StatusBadge label={statusLabel} badgeStyle={paylinkBadgeStyle} />
  ) : pending ? (
    <StatusBadge label={copy.badge.pending} badgeStyle="pending" />
  ) : row.status === "failed" ? (
    <StatusBadge label={row.statusLabel ?? copy.badge.failed} badgeStyle="failed" />
  ) : (
    <StatusBadge label={copy.badge.completed} badgeStyle="paid" />
  )
  const status = <StatusWithReason status={badge} reason={row.error} />

  return (
    <Modal
      variant="bare"
      className="ww-txd"
      label={fmt(copy.label, { title: isLink ? linkTitle : title, amount: amountFace })}
      onClose={onClose}
    >
      <PayModalChrome
        title={isLink ? linkTitle : title}
        subtitle={
          isLink ? null : openContact ? (
            <button type="button" className="zkm-btn-reset ww-txd__link" onClick={openContact}>
              {subtitle}
              <Icon name="chevron-right" size={12} color="currentColor" />
            </button>
          ) : (
            subtitle
          )
        }
        onClose={onClose}
        avatar={
          isLink ? (
            <span className="ww-send-option__icon">
              <Icon name="link" size={24} color="#fff" />
            </span>
          ) : row.avatarIcon ? (
            <Icon name={row.avatarIcon} size={28} color="var(--ink)" />
          ) : (
            <GradientInitialAvatar
              name={avatarName}
              colors={avatarColors(row.contact?.id ?? avatarName)}
              size={52}
            />
          )
        }
      />

      {notice && <p className="ww-txd__notice">{notice}</p>}
      {/* Leaving loses the link's deposit while it proves here; once sent it is the chain's. */}
      {isLink && linkTabLine === "keep" && (
        <div className="ww-txd__notice ww-txd__notice--live" role="status">
          <span>{copy.linkKeepOpen}</span>
        </div>
      )}
      {isLink && linkTabLine === "safe" && (
        <p className="ww-txd__notice ww-txd__notice--safe" role="status">
          {copy.linkSafe}
        </p>
      )}

      {isLink ? (
        <div className="ww-txd__card">
          {note && <ConfirmationSheetDetailRow label={copy.row.note} value={note} />}
          {row.paylinkRow?.to && (
            <ConfirmationSheetDetailRow label={copy.row.validation} value={row.paylinkRow.to} />
          )}
          <ConfirmationSheetDetailRow
            label={copy.row.dateCreated}
            value={pending ? copy.noValue : row.timestamp}
          />
          <ConfirmationSheetDetailRow label={copy.row.txHash} value={hashLink} />
          {row.refundTxHash && (
            <HashRow label={copy.row.refund} hash={row.refundTxHash} url={refundUrl ?? undefined} />
          )}
          <hr className="ww-divider" />
          <ConfirmationSheetDetailRow label={copy.row.amount} value={amountFace} />
          <ConfirmationSheetDetailRow label={copy.row.status} value={status} />
          {row.status !== "failed" && (
            <ConfirmationSheetDetailRow
              label={copy.row.linkExpiry}
              value={expiryLabel(row.paylinkRow?.untilClaimable, nowSec)}
            />
          )}
        </div>
      ) : (
        <div className="ww-txd__card">
          <ConfirmationSheetDetailRow
            label={copy.row.amount}
            value={row.amount.replace(/^[+-]/, "")}
          />
          {note && <ConfirmationSheetDetailRow label={copy.row.note} value={note} />}
          <ConfirmationSheetDetailRow
            label={copy.row.date}
            value={pending ? copy.noValue : row.timestamp}
          />
          <ConfirmationSheetDetailRow label={copy.row.txHash} value={hashLink} />
          {row.refundTxHash && (
            <HashRow label={copy.row.refund} hash={row.refundTxHash} url={refundUrl ?? undefined} />
          )}
          <hr className="ww-divider" />
          <ConfirmationSheetDetailRow label={copy.row.status} value={status} />
        </div>
      )}

      {isLink ? (
        <>
          {linkView?.canShare && (
            <div className="ww-txd__actions">
              {canShare && phone && (
                <PrimaryGradientButton
                  title={copy.share}
                  buttonStyle="secondary"
                  leadingIcon="share"
                  onClick={() => {
                    // A dismissed share sheet rejects too.
                    void bestEffort(
                      "unknown",
                      navigator.share({
                        text: fmt(copy.shareText, { amount: amountFace }),
                        url: paylinkRowShareUrl(
                          session.page.platform.links,
                          row.paylink!,
                          session.network,
                        ),
                      }),
                    )
                  }}
                />
              )}
              <PrimaryGradientButton
                title={copied ? copy.copied : copy.copyPaylink}
                leadingIcon={copied ? "check" : "file-copy"}
                onClick={() =>
                  void copyText(
                    paylinkRowShareUrl(session.page.platform.links, row.paylink!, session.network),
                  ).then((copiedLink) => copiedLink && onClose())
                }
              />
            </div>
          )}
          {recovery && fragment && row.paylinkRow && (
            <PrimaryGradientButton
              title={recovery === "reclaim" ? copy.reclaim : copy.cancelLink}
              buttonStyle="danger"
              isDisabled={checking}
              onClick={() =>
                pauseForMove(() => {
                  const token = row.paylinkRow?.token
                  setRecovering({
                    action: recovery,
                    fragment,
                    paylinkRow: row.paylinkRow!,
                    amount: token
                      ? usdFigure(String(token.amount))
                      : row.amount.replace(/^[+-]/, ""),
                    createdMs: row.timestampMs,
                    previous: madeByPrevious(
                      row.paylinkRow!,
                      accountAddress,
                      previousCreator?.address,
                    ),
                  })
                })
              }
            />
          )}
          {signUpOnly && <p className="ww-txd__notice">{copy.signUpOnly[signUpOnly]}</p>}
        </>
      ) : (
        // ponytail: cancellation is out of scope; a pending row shows no footer action.
        !pending &&
        openContact && (
          <button type="button" className="zkm-btn-reset ww-txd__all" onClick={openContact}>
            {copy.seeAll}
          </button>
        )
      )}
    </Modal>
  )
}
