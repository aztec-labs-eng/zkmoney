import { useStore } from "@obsidion/front-core/react"
import { InfoBox } from "@obsidion/web-ds"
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
  remind,
  onRemind,
}: {
  tag: string
  at: number
  remind?: Report
  onRemind: () => void
}) {
  const due = useStore(useSession().page.wallClock, (now) => remindable(at, now))
  const sending = remind?.kind === "sending"
  if (!due && !sending) return null
  return (
    <div className={paid.remind} data-testid="paid-claim">
      <InfoBox icon="clock" action={{ title: copy.remind, onClick: onRemind, disabled: sending }}>
        {fmt(copy.waitingConfirm, { tag })}
      </InfoBox>
      {remind?.kind === "failed" && (
        <p className="ww-invite-modal-error" role="alert">
          {errorMessage(remind.error)}
        </p>
      )}
    </div>
  )
}
