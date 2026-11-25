/**
 * The leave prompt while leaving would lose a transaction. Moving between screens never triggers
 * it: operations outlive the screen that started them. Nor does the reload of a tab another tab
 * took over: taking over already warned that it interrupts this tab's work. An exit the app starts
 * asks before it stops anything, and the browser's own prompt then stays quiet.
 */
import { useEffect } from "react"
import { fireEvent } from "../../lib/analytics"
import { isActiveTab } from "../../platform/storage/activeTab"
import { confirmPageExit } from "../../platform/storage/walletStorage"
import { leaveGuardCopy } from "./LeaveGuardMount.copy"
import { useTabBoundOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useStore } from "@obsidion/front-core/react"
import { openedSession } from "../../session/session"

export function LeaveGuardMount(): null {
  const flow = useTabBoundOperation(useStore(openedSession))?.flow
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (!flow) return
    let confirmed = false
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (confirmed || !isActiveTab()) return
      event.preventDefault()
      // Browsers that predate `preventDefault` here prompt only on a non-empty returnValue.
      event.returnValue = ""
      fireEvent("proving_leave_prompted", { flow })
    }
    const offExit = confirmPageExit(() => {
      if (!isActiveTab()) return true
      fireEvent("proving_leave_prompted", { flow })
      confirmed = window.confirm(leaveGuardCopy.confirm)
      return confirmed
    })
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => {
      offExit()
      window.removeEventListener("beforeunload", onBeforeUnload)
    }
  }, [flow])
  return null
}
