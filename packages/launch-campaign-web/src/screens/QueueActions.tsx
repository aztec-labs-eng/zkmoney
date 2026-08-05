import { useEffect, useState, type ReactNode } from "react"
import { useApp } from "../state/AppContext"
import { api } from "../mocks"
import { queue as copy } from "../copy"
import { Frame, GlowBackdrop, UserHeader } from "../components/Chrome"
import { NotificationsModal } from "../flows/NotificationsModal"
import { VerifyFlow } from "../flows/VerifyFlow"
import { ShareTagModal } from "../flows/ShareTagModal"
import { InviteModal } from "../flows/InviteModal"
import aztecSymbol from "../assets/icons/aztec-symbol.svg"
import xLogo from "../assets/icons/x-logo.svg"
import linkLine from "../assets/icons/link-line.svg"
import walletLine from "../assets/icons/wallet-line.svg"
import shareBox from "../assets/icons/share-box.svg"
import bellLine from "../assets/icons/bell-line.svg"

function ActionRow({
  icon,
  title,
  subtext,
  right,
}: {
  icon: ReactNode
  title: string
  subtext: string
  right: ReactNode
}) {
  return (
    <div className="lc-action">
      <span className="lc-action__icon">{icon}</span>
      <span className="lc-action__info">
        <span className="lc-action__title">{title}</span>
        <span className="lc-action__subtext">{subtext}</span>
      </span>
      {right}
    </div>
  )
}

function RowCta({
  label,
  icon,
  gradient = false,
  onClick,
}: {
  label: string
  icon: string
  gradient?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={`lc-row-cta ${gradient ? "lc-row-cta--gradient" : ""}`} onClick={onClick}>
      {label}
      <img src={icon} alt="" width={14} height={14} />
    </button>
  )
}

const DoneLabel = ({ children }: { children: ReactNode }) => <span className="lc-done-label">{children}</span>

/** Screen 3 — queue position + the four queue-jump action rows. */
export function QueueActions() {
  const app = useApp()
  const [queue, setQueue] = useState(api.getQueueStatus())
  useEffect(() => api.subscribeQueueStatus(setQueue), [])

  return (
    <Frame className="lc-queue">
      <GlowBackdrop />
      <UserHeader />
      <div className="lc-queue__content">
        <div className="lc-queue__number">
          <p className="lc-queue__label">{copy.positionLabel}</p>
          <p className="lc-queue__position">{copy.position(queue.position.toLocaleString("en-US"))}</p>
          <p className="lc-mono-green">{copy.delta(queue.movedUpToday.toLocaleString("en-US"))}</p>
          <p className="lc-queue__wait">
            {copy.estimatedWaitPrefix}
            <strong>{copy.estimatedWait(queue.estimatedWaitDays)}</strong>
          </p>
        </div>
        <h2 className="lc-queue__section">{copy.sectionHeader}</h2>
        <div className="lc-queue__actions">
          <ActionRow
            icon={<span className="lc-action__zk">zk</span>}
            title={copy.rows.pastUser.title}
            subtext={copy.rows.pastUser.subtext}
            right={
              app.rolesVerified.pastZkMoneyUser ? (
                <DoneLabel>{copy.verifiedLabel}</DoneLabel>
              ) : (
                <RowCta label={copy.rows.pastUser.cta} icon={walletLine} gradient onClick={() => app.openModal("verifyPastUser")} />
              )
            }
          />
          <hr className="lc-divider" />
          <ActionRow
            icon={<img src={aztecSymbol} alt="" width={27} height={27} />}
            title={copy.rows.aztecSale.title}
            subtext={copy.rows.aztecSale.subtext}
            right={
              app.rolesVerified.aztecSaleParticipant ? (
                <DoneLabel>{copy.verifiedLabel}</DoneLabel>
              ) : (
                <RowCta label={copy.rows.aztecSale.cta} icon={walletLine} onClick={() => app.openModal("verifyAztecSale")} />
              )
            }
          />
          <hr className="lc-divider" />
          <ActionRow
            icon={<img src={xLogo} alt="" width={27} height={27} />}
            title={copy.rows.shareTag.title}
            subtext={copy.rows.shareTag.subtext}
            right={
              app.shareCompleted ? (
                <DoneLabel>{copy.completedLabel}</DoneLabel>
              ) : (
                <RowCta label={copy.rows.shareTag.cta} icon={xLogo} onClick={() => app.openModal("shareTag")} />
              )
            }
          />
          <hr className="lc-divider" />
          <ActionRow
            icon={<img src={linkLine} alt="" width={26} height={26} />}
            title={copy.rows.invite.title}
            subtext={copy.rows.invite.subtext}
            right={
              <span className="lc-action__invite-right">
                {app.joinedCount > 0 && <DoneLabel>{copy.joinedLabel(app.joinedCount)}</DoneLabel>}
                <RowCta label={copy.rows.invite.cta} icon={shareBox} onClick={() => app.openModal("invite")} />
              </span>
            }
          />
        </div>
        <button type="button" className="lc-link-btn lc-queue__notify" onClick={() => app.openModal("notifications")}>
          <img src={bellLine} alt="" width={20} height={20} />
          {copy.notifyFooter}
        </button>
      </div>
      {app.modal === "notifications" && <NotificationsModal />}
      {app.modal === "verifyPastUser" && <VerifyFlow role="pastZkMoneyUser" />}
      {app.modal === "verifyAztecSale" && <VerifyFlow role="aztecSaleParticipant" />}
      {app.modal === "shareTag" && <ShareTagModal />}
      {app.modal === "invite" && <InviteModal />}
    </Frame>
  )
}
