import { Icon } from "@obsidion/web-ds"
import { usdAtomicFloor } from "../../ui/format"
import type { OldVersionLeftovers } from "./oldVersionLeftovers"

/** Names what an old version still holds that Home's balances leave out. */
export function OldVersionLeftoversNotice({ left }: { left: OldVersionLeftovers }) {
  if (!left.links) return null
  const links = left.linkCount === 1 ? "an unclaimed paylink" : `${left.linkCount} unclaimed paylinks`
  return (
    <p className="ww-requests-unavailable" role="status">
      <Icon name="information-line" size={16} />
      {`Still on the old version: ${usdAtomicFloor(left.links)} in ${links}. `}
      They are safe there, but this version can't move them yet.
    </p>
  )
}
