/**
 * A payer who said they paid another way, an hour after they said so: a note that the requester
 * still has to confirm. It sits over the paid page's lead, set apart from it.
 */
import { useStore } from "@obsidion/front-core/react"
import { InfoBox } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import paid from "../paidPage.module.css"

/** How long the requester has to confirm before the payer reads that they haven't. */
const CONFIRM_GRACE_MS = 3_600_000

export function PaidClaimNote({
  tag,
  at,
}: {
  tag: string
  /** When the payer told the requester. */
  at: number
}) {
  const due = useStore(useSession().page.wallClock, (now) => now - at >= CONFIRM_GRACE_MS)
  if (!due) return null
  return (
    <div className={paid.note} data-testid="paid-claim">
      <InfoBox icon="clock">{fmt(copy.waitingConfirm, { tag })}</InfoBox>
    </div>
  )
}
