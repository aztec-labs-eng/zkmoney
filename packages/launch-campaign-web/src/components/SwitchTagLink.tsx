import { ping, type TagSwitchScreen } from "../lib/metrics"
import { useApp } from "../state/app"

/** The quiet way out of a signed-in account: sign out here, so the landing page offers a new tag. */
export function SwitchTagLink({ screen }: { screen: TagSwitchScreen }) {
  const { signOut } = useApp()
  return (
    <button
      type="button"
      className="lcw-switch-tag"
      onClick={() => {
        ping("campaign_tag_switch_clicked", { screen })
        void signOut()
      }}
    >
      Pick a different tag
    </button>
  )
}
