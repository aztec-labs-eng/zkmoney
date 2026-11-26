/**
 * The leave prompt while leaving would lose a transaction. Moving between screens never triggers
 * it: operations outlive the screen that started them. Nor does the reload of a tab another tab
 * took over: taking over already warned that it interrupts this tab's work. An exit the app starts
 * asks before it stops anything, and the browser's own prompt then stays quiet.
 */
import { useEffect } from "react"
import type { ReadonlyStore } from "@obsidion/front-core"
import { useAnalytics } from "../../lib/analytics"
import { isActiveTab, type TabState } from "../../platform/storage/activeTab"
import { confirmPageExit } from "../../platform/storage/walletStorage"
import copy from "@obsidion/wallet-features/operations/LeaveGuardMount.copy"
import { useTabBoundOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../session/session"

export function LeaveGuardMount({ tab }: { tab: ReadonlyStore<TabState> }): null {
  const analytics = useAnalytics()
  const flow = useTabBoundOperation(useOpenSession())?.flow
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (!flow) return
    let confirmed = false
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (confirmed || !isActiveTab(tab)) return
      event.preventDefault()
      // Browsers that predate `preventDefault` here prompt only on a non-empty returnValue.
      event.returnValue = ""
      analytics.fireEvent("proving_leave_prompted", { flow })
    }
    const offExit = confirmPageExit(() => {
      if (!isActiveTab(tab)) return true
      analytics.fireEvent("proving_leave_prompted", { flow })
      confirmed = window.confirm(copy.confirm)
      return confirmed
    })
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => {
      offExit()
      window.removeEventListener("beforeunload", onBeforeUnload)
    }
  }, [flow, tab, analytics])
  return null
}
