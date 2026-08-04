import { Icon } from "@obsidion/web-ds"
import { ActionRow } from "../components/ActionRow"
import { DiamondIcon, GiftIcon } from "../components/icons"
import { SiteHeader } from "../components/SiteHeader"
import type { Campaign } from "../campaign/useCampaign"
import { fill, QUEUE, ROW_LABELS } from "../copy"
import { useQueueStatus } from "../mocks/hooks"
import zkMoneyIcon from "../assets/zkMoneyIcon.png"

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
          <ActionRow
            icon={<img src={zkMoneyIcon} alt="" width={20} height={20} />}
            title={ROW_LABELS.pastZkMoney}
            // Past zk.money users are prioritised over the other verification types, so this
            // row alone advertises early access rather than a queue jump.
            reward={QUEUE.rewardEarlyAccess}
            status={isVerified("pastZkMoney") ? QUEUE.statusVerified : undefined}
            cta={
              isVerified("pastZkMoney")
                ? undefined
                : {
                    label: "Verify",
                    onClick: () => openOverlay({ kind: "verify", flow: "pastZkMoney" }),
                  }
            }
          />
          <ActionRow
            icon={<DiamondIcon size={18} />}
            title={ROW_LABELS.aztecSale}
            reward={QUEUE.rewardQueueJump}
            status={isVerified("aztecSale") ? QUEUE.statusVerified : undefined}
            cta={
              isVerified("aztecSale")
                ? undefined
                : {
                    label: "Verify",
                    onClick: () => openOverlay({ kind: "verify", flow: "aztecSale" }),
                  }
            }
          />
          <ActionRow
            icon={<Icon name="x-logo" size={17} />}
            title={ROW_LABELS.shareTag}
            reward={QUEUE.rewardQueueJump}
            status={tagShared ? QUEUE.statusCompleted : undefined}
            cta={
              tagShared
                ? undefined
                : { label: "Share X", onClick: () => openOverlay({ kind: "shareTag" }) }
            }
          />
          <ActionRow
            icon={<GiftIcon size={18} />}
            title={ROW_LABELS.invite}
            reward={QUEUE.rewardQueueJump}
            // Referrals are ongoing, so this row keeps counting instead of locking to a
            // completed state.
            status={referralJoins > 0 ? fill(QUEUE.statusJoined, { n: referralJoins }) : undefined}
            cta={{ label: "Invite", onClick: () => openOverlay({ kind: "invite" }) }}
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
