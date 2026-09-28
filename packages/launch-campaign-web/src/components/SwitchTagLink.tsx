import { useApp } from "../state/app"

/** The quiet way out of a signed-in account: sign out here, so the landing page offers a new tag. */
export function SwitchTagLink() {
  const { signOut } = useApp()
  return (
    <button type="button" className="lcw-switch-tag" onClick={() => void signOut()}>
      Pick a different tag
    </button>
  )
}
