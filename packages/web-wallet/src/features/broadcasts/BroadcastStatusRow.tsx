/**
 * The line under an address whose broadcast has not landed: where it stands, and the way to try
 * again once the ledger has stopped retrying it. Funds sent meanwhile wait at the address.
 */
import type { ReactNode } from "react"
import { Spinner } from "@obsidion/web-ds"
import { broadcastStatusLine, useBroadcastStatus } from "./useBroadcastStatus"

/** `fallback` reads while the ledger does not hold the address yet, e.g. before a tick owes it. */
export function BroadcastStatusRow({
  address,
  fallback = broadcastStatusLine({ kind: "waiting" }, 0),
}: {
  address: string
  fallback?: ReactNode
}) {
  const { status, now, retry } = useBroadcastStatus(address)
  if (!status)
    return (
      <div className="ww-send-to__note" data-testid="broadcast-status" data-status="unknown">
        <Spinner size={12} />
        <span>{fallback}</span>
      </div>
    )
  if (status.kind === "published") return null
  const working = status.kind === "proving" || status.kind === "waiting"
  return (
    <div className="ww-send-to__note" data-testid="broadcast-status" data-status={status.kind}>
      {working && <Spinner size={12} />}
      <span>{broadcastStatusLine(status, now)}</span>
      {status.kind === "attention" && (
        <button type="button" className="zkm-btn-reset ww-send-to__link" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  )
}
