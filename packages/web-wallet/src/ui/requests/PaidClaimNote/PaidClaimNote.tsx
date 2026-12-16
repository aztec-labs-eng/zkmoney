/**
 * A payer who said they paid another way, an hour after they last said so: a button that says it
 * again, for a requester who may not have heard, under what the requester still has to do. It sits
 * over the paid page's lead, set apart from it.
 */
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { Report } from "@obsidion/wallet-features/flows/requests/requestLandingTransition"
import { remindable } from "@obsidion/wallet-features/flows/requests/requestReports"
import copy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import paid from "../paidPage.module.css"

export function PaidClaimNote({
  tag,
  at,
  waiting = false,
  remind,
  onRemind,
}: {
  tag: string
  /** When the payer last told the requester. */
  at: number
  /** The requester confirms the payment, and hasn't yet. */
  waiting?: boolean
  remind?: Report
  onRemind: () => void
}) {
  const due = useStore(useSession().page.wallClock, (now) => remindable(at, now))
  const sending = remind?.kind === "sending"
  if (!due && !sending) return null
  return (
    <div className={paid.remind} data-testid="paid-claim">
      {waiting && <p className="ww-invite-modal-foot">{fmt(copy.waitingConfirm, { tag })}</p>}
      {remind?.kind === "failed" && (
        <p className="ww-invite-modal-error" role="alert">
          {errorMessage(remind.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={fmt(copy.remind, { tag })}
        buttonStyle="secondary"
        isLoading={sending}
        isDisabled={sending}
        onClick={onRemind}
      />
    </div>
  )
}
