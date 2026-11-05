import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { usdAtomicFloor } from "../../../ui/format"
import type { OldVersionLeftovers } from "../oldVersionLeftovers"
import copy from "./OldVersionLeftoversNotice.copy"

/** Names what an old version still holds that Home's balances leave out. */
export function OldVersionLeftoversNotice({ left }: { left: OldVersionLeftovers }) {
  if (!left.links) return null
  const links = left.linkCount === 1 ? copy.oneLink : fmt(copy.links, { count: left.linkCount })
  return (
    <p className="ww-requests-unavailable" role="status">
      <Icon name="information-line" size={16} />
      {fmt(copy.notice, { amount: usdAtomicFloor(left.links), links })}
    </p>
  )
}
