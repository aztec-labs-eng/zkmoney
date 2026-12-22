import type { ReadonlyStore } from "@obsidion/front-core"
import { useAnalytics } from "../../../lib/analytics"
import { isActiveTab, type TabState } from "../../../platform/storage/activeTab"
import { useTabBoundOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../../session/session"
import { useDomEffect } from "../../parts/useDomEffect"

export function LeaveGuard({ tab }: { tab: ReadonlyStore<TabState> }): null {
  const analytics = useAnalytics()
  const flow = useTabBoundOperation(useOpenSession())?.flow
  useDomEffect(() => {
    if (!flow) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isActiveTab(tab)) return
      event.preventDefault()
      event.returnValue = ""
      analytics.fireEvent("proving_leave_prompted", { flow })
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [flow, tab, analytics])
  return null
}
