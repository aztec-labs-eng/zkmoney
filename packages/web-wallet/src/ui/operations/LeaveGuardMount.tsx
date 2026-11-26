/**
 * The browser's own leave prompt while leaving would lose a transaction. Moving between screens
 * never triggers it: operations outlive the screen that started them. Nor does the reload of a tab
 * another tab took over: taking over already warned that it interrupts this tab's work.
 */
import { useEffect } from "react"
import type { ReadonlyStore } from "@obsidion/front-core"
import { useAnalytics } from "../../lib/analytics"
import { isActiveTab, type TabState } from "../../platform/storage/activeTab"
import { useTabBoundOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../session/session"

export function LeaveGuardMount({ tab }: { tab: ReadonlyStore<TabState> }): null {
  const analytics = useAnalytics()
  const flow = useTabBoundOperation(useOpenSession())?.flow
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (!flow) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isActiveTab(tab)) return
      event.preventDefault()
      // Browsers that predate `preventDefault` here prompt only on a non-empty returnValue.
      event.returnValue = ""
      analytics.fireEvent("proving_leave_prompted", { flow })
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [flow, tab, analytics])
  return null
}
