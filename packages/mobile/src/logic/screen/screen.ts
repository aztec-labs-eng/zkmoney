import type { EngineAccount, EngineState } from "@obsidion/mobile-engine/protocol"
import { PROTOCOL } from "../engineClient/engineClient.ts"

export type AppScreen =
  /** The page speaks another bridge protocol: one bundled from another build may post anything. */
  | { name: "outdated"; protocol: unknown }
  /** The landing, from the first frame: the boot, the sign-in and its dialogs, up to the first balance. */
  | { name: "landing" }
  | { name: "home"; account: EngineAccount }

/**
 * The screen the page's state calls for. The landing holds the whole way in: it shows while the
 * wallet boots, through the sign-in, and until the signed-in account's first balance is read, which
 * on a fresh phone is the first sync. A balance, once read, stays until the account signs out.
 */
export function screenFor(state: EngineState | undefined): AppScreen {
  if (state && state.protocol !== PROTOCOL) return { name: "outdated", protocol: state.protocol }
  if (state?.account?.balance) return { name: "home", account: state.account }
  return { name: "landing" }
}
