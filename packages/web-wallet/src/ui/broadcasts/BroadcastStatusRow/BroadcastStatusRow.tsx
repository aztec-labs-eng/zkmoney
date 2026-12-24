/**
 * The line under an address whose broadcast has not landed: where it stands. Funds sent meanwhile
 * wait at the address.
 */
import type { ReactNode } from "react"
import { ProvingStage } from "@obsidion/core/types"
import { selectSipaDeposit } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Spinner, TextLink } from "@obsidion/web-ds"
import { useSession } from "../../../session/session"
import {
  broadcastStatus,
  type BroadcastStatus,
} from "@obsidion/wallet-features/broadcasts/broadcastStatus"
import copy from "@obsidion/wallet-features/broadcasts/BroadcastStatusRow/BroadcastStatusRow.copy"

const STAGE: Record<ProvingStage, string> = {
  [ProvingStage.Simulating]: copy.stage.preparing,
  [ProvingStage.Witgen]: copy.stage.preparing,
  [ProvingStage.Proving]: copy.stage.proving,
  [ProvingStage.Mining]: copy.stage.mining,
}

/** The statuses in which nothing runs until something outside the broadcast changes. */
const HELD: ReadonlySet<BroadcastStatus> = new Set([
  "unlock",
  "registration",
  "moving",
  "allowance",
  "fees",
])

/** `fallback` reads while no broadcast is owed for the address yet, e.g. before a tick owes it. */
export function BroadcastStatusRow({
  address,
  fallback = copy.waiting,
}: {
  address: string
  fallback?: ReactNode
}) {
  const { sipaDeposits, tasks, wake, page } = useSession()
  const job = useStore(sipaDeposits.view, (set) => selectSipaDeposit(set, address)?.broadcast)
  const { wallClock } = useSession().page
  const now = useStore(wallClock)
  const operationId = job?.operationId
  const stage = useStore(page.prover.progress, (p) =>
    operationId ? p.stages[operationId]?.stage ?? null : null,
  )
  if (!job)
    return (
      <div className="ww-send-to__note" data-testid="broadcast-status" data-status="unknown">
        <Spinner size={12} />
        <span>{fallback}</span>
      </div>
    )
  const status = broadcastStatus(job, now)
  if (status === "published") return null
  const working = !HELD.has(status)
  const line = status === "proving" ? (stage ? STAGE[stage] : copy.proving) : copy[status]
  return (
    <div className="ww-send-to__note" data-testid="broadcast-status" data-status={status}>
      {working && <Spinner size={12} />}
      <span>{line}</span>
      {status === "retrying" && (
        <TextLink
          testId="broadcast-retry"
          onClick={() =>
            void sipaDeposits
              .apply(address, { type: "broadcastRetry" })
              .then(() => wake(tasks.sipaBroadcasts))
          }
          inline
        >
          {copy.retry}
        </TextLink>
      )}
    </div>
  )
}
