/**
 * The periodic chain check for a booted session: every five minutes while the tab is visible, the node's
 * tips and archive are judged against L1 again. Behind raises the lag notice; a confirmed
 * disagreement is logged, and the next boot refuses the node.
 */
import { useEffect } from "react"
import { NODE_CHAIN_POLL_MS, type NodeChainState } from "@obsidion/front-core"
import { pauseWhenHidden } from "../../platform/visibilityScheduler"
import { usePxeBoot } from "../../ui/PxeBoot"

export function NodeChainMount(): null {
  const { bootStatus, monitor, setNodeLag } = usePxeBoot()
  const ready = bootStatus === "ready"

  useEffect(() => {
    if (!ready || !monitor) return
    const onState = (state: NodeChainState) => {
      setNodeLag(
        state.status === "behind" && state.behindBy !== undefined
          ? { checkpoints: state.behindBy }
          : undefined,
      )
      if (state.status === "disagrees") {
        console.warn(
          "[NodeChainMount] the node disagrees with L1; the next boot refuses it",
          state.reason,
        )
      }
    }
    const unsubscribe = monitor.subscribe(onState)
    onState(monitor.getState())
    // No pass on mount: the boot just ran one. The scheduler's catch-up tick on tab return is the
    // pass on show.
    const handle = pauseWhenHidden.setInterval(
      () => void monitor.runPass({ phase: "periodic" }),
      NODE_CHAIN_POLL_MS,
    )
    return () => {
      unsubscribe()
      pauseWhenHidden.clearInterval(handle)
    }
  }, [ready, monitor, setNodeLag])

  return null
}
