import { Icon, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/activity/OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice.copy"

/** This browser's withdrawals from old versions are hidden because their saved records didn't read. */
export function OldVersionWithdrawalsNotice({ retry }: { retry: () => void }) {
  return (
    <p
      className="ww-requests-unavailable"
      role="status"
      data-testid="old-version-withdrawals-unavailable"
    >
      <Icon name="information-line" size={16} />
      {copy.unavailable}{" "}
      <TextLink onClick={retry} inline>
        {copy.tryAgain}
      </TextLink>
    </p>
  )
}
