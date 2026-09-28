import { Icon } from "@obsidion/web-ds"
import { getConfig } from "../config/env"
import { usePxeBoot } from "./PxeBoot"
import "./configNotice.css"

/** Shown while the node is behind L1's pending checkpoint; clears itself when it catches up. */
export function NodeLagNotice() {
  const { nodeLag } = usePxeBoot()
  if (!nodeLag) return null
  const fromSettings = getConfig().endpoints.node.source === "settings"
  const n = nodeLag.checkpoints
  return (
    <div className="ww-node-lag-notice" role="status" data-testid="node-lag-notice">
      <Icon name="alert-circle" size={18} color="var(--accent-gold)" />
      <span className="ww-node-lag-notice__text">
        Your node is {n} checkpoint{n === 1 ? "" : "s"} behind the network. Balances and incoming
        payments may be stale.
        {fromSettings ? " You can change the node under Settings → Advanced → Endpoints." : ""}
      </span>
    </div>
  )
}
