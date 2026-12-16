import { Navigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import {
  selectDepositRoute,
  selectDepositShow,
} from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { Opened } from "../../parts/useScreenFlow"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import { DepositScreen } from "../DepositScreen/DepositScreen"
import { withAddMoney } from "../../registration/useOpenDeposit"

/**
 * `/deposit` behind its gate. There is no deposit page: once the open registration's stage is known
 * it opens Add money over Home, or goes where `selectDepositShow` sends an owed registration.
 */
export function DepositRoute() {
  const session = useSession()
  const open = useOpenRegistration(session)
  const to = useStore(session.owedRegistration, selectDepositRoute)
  const show = selectDepositShow({ to, stageUnread: !!open?.record && open.stage === undefined })
  if (show === "wait") return <BootSplash inShell />
  if (show === "screen") return <Navigate to="/" replace state={withAddMoney(null, true)} />
  return (
    <>
      <Navigate to={show.to} replace />
      {show.sheet && (
        <Opened key="deposit-sheet" fire={() => session.page.depositSheet.set(true)} />
      )}
    </>
  )
}

/** Add money over the current page, with the deposit page's gate and holds, as `selectDepositShow` decides. */
export function AddMoneyOver({ onClose }: { onClose: () => void }) {
  const session = useSession()
  const verdict = useActionVerdict(session, "deposit", useDemoMode().active())
  const open = useOpenRegistration(session)
  const to = useStore(session.owedRegistration, selectDepositRoute)
  const show = selectDepositShow({
    to,
    stageUnread: !!open?.record && open.stage === undefined,
    verdict,
  })
  if (show === "wait") return null
  if (show === "screen") return <DepositScreen over={{ onClose }} />
  return <Navigate to={show.to} replace />
}
