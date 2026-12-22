import { Icon, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/activity/OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice.copy"

export function OldVersionWithdrawalsNotice({ retry }: { retry: () => void }) {
  return (
    <p className="ww-requests-unavailable" role="status">
      <Icon name="information-line" size={16} />
      {copy.unavailable}{" "}
      <TextLink onClick={retry} inline>
        {copy.tryAgain}
      </TextLink>
    </p>
  )
}
