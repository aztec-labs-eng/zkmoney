import type { EngineAccount, EngineState } from "@obsidion/mobile-engine/protocol"
import { PROTOCOL } from "../engineClient/engineClient.ts"

export type AppScreen =
  | { name: "engine" }
  /** The page speaks another bridge protocol: one bundled from another build may post anything. */
  | { name: "outdated"; protocol: unknown }
  | { name: "signIn" }
  | { name: "home"; account: EngineAccount }

/**
 * The screen the page's state calls for. A sign-in in flight keeps its screen: the page boots its
 * wallet again to empty a PXE that holds another account, and reads as loading meanwhile.
 */
export function screenFor(state: EngineState | undefined, signingIn: boolean): AppScreen {
  if (state && state.protocol !== PROTOCOL) return { name: "outdated", protocol: state.protocol }
  if (state?.account) return { name: "home", account: state.account }
  if (state?.wallet === "ready" || signingIn) return { name: "signIn" }
  return { name: "engine" }
}
