import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { ActionRow } from "../components/ActionRow"
import { DiamondIcon, GiftIcon } from "../components/icons"
import { SiteHeader } from "../components/SiteHeader"
import type { Campaign } from "../campaign/useCampaign"
import { fill, QUEUE, ROW_LABELS, VERIFY_FLOWS } from "../copy"
import { useQueueStatus } from "../mocks/hooks"
import { ROLES_BY_PRIORITY, type RoleId } from "../mocks"
import zkMoneyIcon from "../assets/zkMoneyIcon.png"

const ROLE_ICONS: Record<RoleId, ReactNode> = {
  pastZkMoney: <img src={zkMoneyIcon} alt="" width={20} height={20} />,
  aztecSale: <DiamondIcon size={18} />,
}

/** Screen 3: the queue-position and actions hub. */
export function QueueActionsScreen({ handle, campaign }: { handle: string; campaign: Campaign }) {
  const { position, spotsGainedToday, estimatedWaitDays } = useQueueStatus()
  const { isVerified, tagShared, referralJoins, openOverlay } = campaign

  return (
    <>
      <SiteHeader handle={handle} />
      <main className="lc-queue">
        <p className="lc-queue__label">{QUEUE.positionLabel}</p>
        <p className="lc-queue__position">#{position.toLocaleString("en-US")}</p>
        <p className="lc-queue__delta">
          <span className="lc-queue__delta-caret" aria-hidden="true" />
          {fill(QUEUE.delta, { n: spotsGainedToday })}
        </p>
        <p className="lc-queue__wait">{fill(QUEUE.estimatedWait, { n: estimatedWaitDays })}</p>

        <h2 className="lc-queue__section">{QUEUE.sectionHeader}</h2>

        <ul className="lc-actions">
          {ROLES_BY_PRIORITY.map((role) => (
            <ActionRow
              key={role}
              icon={ROLE_ICONS[role]}
              title={VERIFY_FLOWS[role].rowLabel}
              reward={VERIFY_FLOWS[role].reward}
              status={isVerified(role) ? QUEUE.statusVerified : undefined}
              cta={
                isVerified(role)
                  ? undefined
                  : {
                      label: QUEUE.ctaVerify,
                      onClick: () => openOverlay({ kind: "verify", flow: role }),
                    }
              }
            />
          ))}
          <ActionRow
            icon={<Icon name="x-logo" size={17} />}
            title={ROW_LABELS.shareTag}
            reward={QUEUE.rewardQueueJump}
            status={tagShared ? QUEUE.statusCompleted : undefined}
            cta={
              tagShared
                ? undefined
                : { label: QUEUE.ctaShare, onClick: () => openOverlay({ kind: "shareTag" }) }
            }
          />
          <ActionRow
            icon={<GiftIcon size={18} />}
            title={ROW_LABELS.invite}
            reward={QUEUE.rewardQueueJump}
            // Referrals are ongoing, so this row keeps counting instead of locking to a
            // completed state.
            status={referralJoins > 0 ? fill(QUEUE.statusJoined, { n: referralJoins }) : undefined}
            cta={{ label: QUEUE.ctaInvite, onClick: () => openOverlay({ kind: "invite" }) }}
          />
        </ul>

        <button
          type="button"
          className="lc-queue__notify"
          onClick={() => openOverlay({ kind: "notifications", auto: false })}
        >
          <Icon name="bell" size={12} />
          {QUEUE.notificationsLink}
        </button>
      </main>
    </>
  )
}
