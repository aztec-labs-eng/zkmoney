/**
 * The periodic chain check for a booted session: every five minutes while the tab is visible, the node's
 * tips and archive are judged against L1 again. Behind raises the lag notice; a confirmed
 * disagreement refuses the session and shuts it down in order before the boot error screen renders.
 */
import { useEffect } from "react"
import {
  NODE_CHAIN_POLL_MS,
  type ChainMismatchError,
  type NodeChainMonitor,
  type NodeChainState,
  refuse,
  whenNothingAdmitted,
} from "@obsidion/front-core"
import { pauseWhenHidden } from "../../platform/visibilityScheduler"
import { describeBootError, usePxeBoot, type BootError } from "../../ui/PxeBoot"
import { disposeReorgMonitor } from "../notifications/reorgMonitorHandle"
import { disposeOperationsResolver } from "../operations/OperationsMount"
import { disposeWithdrawalTracker } from "../withdraw/withdrawGateway"

const warn = (what: string) => (err: unknown) =>
  console.warn(`[NodeChainMount] ${what} failed during the shutdown:`, err)

/** The whole shutdown's budget: a node that never answers an admitted send or a receipt read must not keep the wallet on it. */
export const SHUTDOWN_DEADLINE_MS = 60_000

/**
 * Close the session: nothing new is admitted (and the node guard rejects sends), every loop that
 * writes payment state from the node is disposed at once, then admitted work finishes. The scanners
 * the routes own keep running until `failBoot` unmounts them. Every step is invoked; each is awaited
 * only until the one deadline. Resolves with the error the screen shows.
 */
export async function refuseSession(
  monitor: NodeChainMonitor,
  reason: ChainMismatchError,
  markRefused: () => void,
): Promise<BootError> {
  refuse()
  markRefused()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(
        "[NodeChainMount] the shutdown deadline passed; the remaining steps are not awaited",
      )
      resolve()
    }, SHUTDOWN_DEADLINE_MS)
  })
  const bounded = (what: string, step: Promise<unknown> | void) =>
    Promise.race([Promise.resolve(step).catch(warn(what)), deadline])
  try {
    // Every loop below stops before anything is awaited; a withdrawal a still-admitted operation
    // persists meanwhile is armed again on the next load.
    await Promise.all([
      bounded("operations resolver", disposeOperationsResolver()),
      bounded("reorg monitor", disposeReorgMonitor()),
      bounded("chain monitor", monitor.dispose()),
      bounded("withdrawal tracker", disposeWithdrawalTracker()),
    ])
    await bounded("admitted work", whenNothingAdmitted())
  } finally {
    clearTimeout(timer)
  }
  return describeBootError(reason)
}

export function NodeChainMount(): null {
  const { bootStatus, monitor, setNodeLag, markRefused, failBoot } = usePxeBoot()
  const ready = bootStatus === "ready"

  useEffect(() => {
    if (!ready || !monitor) return
    let refusing = false
    const onState = (state: NodeChainState) => {
      setNodeLag(
        state.status === "behind" && state.behindBy !== undefined
          ? { checkpoints: state.behindBy }
          : undefined,
      )
      if (state.status === "disagrees" && state.reason && !refusing) {
        refusing = true
        void refuseSession(monitor, state.reason, markRefused).then(failBoot)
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
  }, [ready, monitor, setNodeLag, markRefused, failBoot])

  return null
}
