import type { EngineAccount, EngineState } from "@obsidion/mobile-engine/protocol"
import { PROTOCOL } from "../engineClient/engineClient.ts"

export type AppScreen =
  /** The page speaks another bridge protocol: one bundled from another build may post anything. */
  | { name: "outdated"; protocol: unknown }
  | { name: "home"; account: EngineAccount }
  /**
   * No account is open: Wallet draws from the first frame all the same, and the way in fills it.
   * The page may be loading, booting, failing to boot, or opening an account a passkey answered for.
   */
  | { name: "wayIn" }

/** The screen the page's state calls for. */
export function screenFor(state: EngineState | undefined): AppScreen {
  if (state && state.protocol !== PROTOCOL) return { name: "outdated", protocol: state.protocol }
  if (state?.account) return { name: "home", account: state.account }
  return { name: "wayIn" }
}
