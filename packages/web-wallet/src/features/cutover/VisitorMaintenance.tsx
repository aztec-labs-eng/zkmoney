/** The maintenance page for a visitor with no account, during the window. */
import { useEffect, useState } from "react"
import { FREEZE_AT, FREEZES, isFrozen, KEEPS_EXITS, WINDOW_ENDS } from "../../upgradeFreeze"
import { DESKTOP_APP_URL } from "./CutoverGate"
import { MaintenanceScreen } from "./MaintenanceScreen"
import { useNotifyWhenReady } from "./notify"
import { WALLET_FEE_LABEL } from "./WithdrawFlow"

const ZERO = { total: "$0.00", spendable: "$0.00", savings: "$0.00" }

export function VisitorMaintenance() {
  const notify = useNotifyWhenReady()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return (
    <MaintenanceScreen
      balances={ZERO}
      startedAt={FREEZE_AT}
      endsAt={WINDOW_ENDS}
      now={now}
      notified={notify.armed}
      onNotify={notify.arm}
      onGetDesktopApp={() => window.open(DESKTOP_APP_URL, "_blank", "noopener")}
      walletFee={WALLET_FEE_LABEL}
    />
  )
}

/** The web build, past its freeze. */
VisitorMaintenance.shows = () => FREEZES && !KEEPS_EXITS && isFrozen()
