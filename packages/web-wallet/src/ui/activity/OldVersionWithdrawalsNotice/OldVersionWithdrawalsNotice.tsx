import { Icon } from "@zkmoney/design-system"
import copy from "@zkmoney/wallet-features/activity/OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice.copy"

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
      <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={retry}>
        {copy.tryAgain}
      </button>
    </p>
  )
}
