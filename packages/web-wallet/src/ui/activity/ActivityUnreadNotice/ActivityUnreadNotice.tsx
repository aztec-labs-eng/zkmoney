import { Icon, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/activity/ActivityUnreadNotice/ActivityUnreadNotice.copy"

/** The investing assets stayed unread after their retries, so the list can't tell Wallet from Investments. */
export function ActivityUnreadNotice({ retry }: { retry: () => void }) {
  return (
    <p className="ww-requests-unavailable" role="status" data-testid="activity-unread">
      <Icon name="information-line" size={16} />
      {copy.unread}{" "}
      <TextLink testId="activity-unread-retry" onClick={retry} inline>
        {copy.tryAgain}
      </TextLink>
    </p>
  )
}
