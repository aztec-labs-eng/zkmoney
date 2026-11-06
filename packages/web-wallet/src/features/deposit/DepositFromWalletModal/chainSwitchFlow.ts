/** The wallet sheet's Send: it switches the wallet's chain first when the wallet is on another. */
import type { Pace } from "@obsidion/core/cadence"
import type { ScreenFlow } from "../../../ui/useScreenFlow"

/** How long a wallet that said it switched chains has to report the new chain. */
const SWITCH_WAIT_MS = 60_000

export interface ChainSwitchInputs {
  /** The send must switch the wallet's chain first. */
  wrongChain: boolean
  switchNetwork: () => Promise<boolean>
  /** The send itself, as the latest render has it. */
  send: () => Promise<void>
  /** Shows a step of the switch; `ready` is the review. */
  show: (step: "switching" | "switched" | "ready") => void
  /** Says the wallet never reported the chain. */
  stuck: () => void
}

export interface ChainSwitchFlow extends ScreenFlow {
  send(): Promise<void>
  /** The wallet reports the expected chain. */
  reached(): void
}

export function openChainSwitch(pace: Pace, live: () => ChainSwitchInputs): ChainSwitchFlow {
  let ended = new AbortController().signal
  let arrived: (() => void) | undefined
  return {
    start(signal) {
      ended = signal
    },
    reached: () => arrived?.(),
    async send() {
      const { wrongChain, switchNetwork, show } = live()
      if (!wrongChain) return void live().send()
      show("switching")
      if (!(await switchNetwork())) return show("ready")
      if (ended.aborted) return
      // Ends on the wallet reporting the chain, the deadline, or the sheet closing.
      const waiting = new AbortController()
      let landed = false
      arrived = () => {
        landed = true
        waiting.abort()
      }
      const quit = () => waiting.abort()
      ended.addEventListener("abort", quit)
      live().show("switched")
      const deadline = Date.now() + SWITCH_WAIT_MS
      while (!waiting.signal.aborted && Date.now() < deadline) {
        await pace.wait(deadline - Date.now(), waiting.signal)
      }
      arrived = undefined
      ended.removeEventListener("abort", quit)
      if (ended.aborted) return
      live().show("ready")
      if (landed) void live().send()
      else live().stuck()
    },
  }
}
