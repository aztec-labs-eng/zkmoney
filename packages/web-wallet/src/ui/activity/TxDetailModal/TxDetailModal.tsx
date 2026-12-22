import { useState } from "react"
import { formatUnits } from "viem"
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
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { PayModalChrome } from "../../parts/PayModalChrome"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { Modal } from "../../parts/Modal"
import { usdFigure } from "../../parts/format"
import { useL2TxUrl } from "../useL2TxUrl"
import { useBalanceMovingPause } from "@obsidion/wallet-features/flows/backupPasskey/useBalanceMovingPause"
import { creatorLinkAction, isOtherRollupLink, type CreatorLinkAction } from "@obsidion/front-core"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import { LinkRecoverModal } from "../../paylink/LinkRecoverModal"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { usePaylinkDeps } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { HashRow } from "../../parts/detailRows"
import { useCopy } from "../../parts/hooks"
import { linkFragmentOf, type ActivityRowView } from "../../parts/activityView"
import { StatusWithReason } from "../../parts/DepositStatusValue"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import copy from "./TxDetailModal.copy"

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
  note?: string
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
  const checking = useStore(session.paylinkSweep.checking)
  const pauseForMove = useBalanceMovingPause(session)

  const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
  const linkStatus = row.paylinkStatus
  const chainNow = usePolledChainSeconds(session, !!deps)
  const now = useStore(session.page.wallClock)
  const ops = useStore(session.operations.view).records
  const [recovering, setRecovering] = useState<{
    action: CreatorLinkAction
    fragment: string
    paylinkRow: NonNullable<ActivityRowView["paylinkRow"]>
    amount: string
    createdMs: number
  } | null>(null)

  const l2TxUrl = useL2TxUrl(row.networkId)
  const explorerUrl = row.txHash && l2TxUrl ? l2TxUrl(row.txHash) : null
  const refundUrl = row.refundTxHash && l2TxUrl ? l2TxUrl(row.refundTxHash) : null
  const linkView = row.paylinkRow
    ? paylinkRowView(row.paylinkRow, {
        status: row.status,
        create: true,
        linkStatus,
        offer:
          linkStatus && chainNow != null
            ? creatorLinkAction(row.paylinkRow, row.status, {
                nowSec: chainNow,
                liveStatus: linkStatus,
                account: deps && accountAddress,
              })
            : null,
        refundStatus: row.refundStatus,
        refundStarting: !!withOperation(row.paylinkRow, operationIndex(ops)).refunding,
        retired: isOtherRollupLink(row.paylinkRow, networkId),
        nowSec: chainNow ?? Math.floor(now / 1000),
      })
    : undefined
  const state = linkView?.state
  const statusLabel = state ? PAYLINK_ROW_STATUS[state] : copy.badge.completed
  const paylinkBadgeStyle: StatusBadgeStyle = state ? PAYLINK_BADGE_STYLE[state] : "awaitingClaim"
  const recovery = linkView?.recovery ?? null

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
        onClose={onClose}
      />
    )
  }

  const outgoing = row.amount.trim().startsWith("-")
  const pending = row.status === "pending"
  const type = outgoing ? copy.type.send : copy.type.receive
  const title = row.paylink
    ? row.counterparty
    : row.status === "success"
    ? outgoing
      ? copy.title.sent
      : copy.title.received
    : type
  const avatarName = row.contact?.name ?? row.counterparty
  const contactId = row.contact?.id ?? row.counterpartyTag
  const contactPath =
    contactId && !row.paylink ? `/contacts/${encodeURIComponent(contactId)}` : null
  const openContact = contactPath
    ? () => {
        onClose()
        if (pathname !== contactPath) navigate(contactPath)
      }
    : undefined
  const subtitle = row.contact?.tag
    ? fmt(copy.subtitle, { tag: row.contact.tag.replace(/^@/, "") })
    : row.counterparty

  const isLink = !!(row.paylink && fragment && linkStatus)
  const linkTitle = row.status === "success" ? copy.linkTitle.sent : copy.linkTitle.unsettled
  const nowSec = chainNow ?? Math.floor(now / 1000)
  const amountFace = row.amount.replace(/^[+-]/, "")
  const note = noteProp ?? row.note
  const hashLink =
    explorerUrl && row.txHash ? (
      <a className="ww-txd__hash" href={explorerUrl} target="_blank" rel="noreferrer">
        {truncateMiddle(row.txHash, 12)}
        <Icon name="arrow-square-out" size={14} color="currentColor" />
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
              <Icon name="chevron-right" size={9} color="currentColor" />
            </button>
          ) : (
            subtitle
          )
        }
        onClose={onClose}
        onAvatar={isLink ? undefined : openContact}
        avatarLabel={fmt(copy.openChat, { name: avatarName })}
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
              size={52}
              tone={row.contact && row.contact.addressKind !== "ethereum-l1" ? "friend" : "other"}
            />
          )
        }
      />

      {notice && <p className="ww-txd__notice">{notice}</p>}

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
                  leadingIcon="arrow-square-out"
                  onClick={() => {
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
                leadingIcon={copied ? "check" : "copy"}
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
                  const link = row.paylinkRow!
                  setRecovering({
                    action: recovery,
                    fragment,
                    paylinkRow: link,
                    amount: link.token
                      ? usdFigure(formatUnits(link.amountAtomic, link.token.decimals))
                      : row.amount.replace(/^[+-]/, ""),
                    createdMs: row.timestampMs,
                  })
                })
              }
            />
          )}
        </>
      ) : null}
    </Modal>
  )
}
