import type { EngineState } from "@obsidion/mobile-engine/protocol"
import {
  createAppearance,
  type Appearance,
  type AppearanceChoice,
} from "../appearance/appearance.ts"
import type { EngineClient } from "../engineClient/engineClient.ts"
import type { WalletSheet } from "../walletFirst/walletFirst.ts"
import { createDemoEngineClient, type DemoClock } from "./demoEngine.ts"

/** How the way in opens the demo: a hold on its sheet's head, or a link under its buttons. */
export type DemoEntry = { kind: "hold"; ms: number } | { kind: "link" }

/**
 * The way in's entry to the demo, which the App Review notes describe: press and hold the sheet's
 * title for 2 seconds, then let go. `{ kind: "link" }` shows a Try the demo link in its place.
 */
export const DEMO_ENTRY: DemoEntry = { kind: "hold", ms: 2_000 }

/**
 * The way-in sheet opens the demo on a first run and on Welcome back, while the page holds no
 * account and runs no sign-in, so the demo never takes an account's place.
 */
export function offersDemo(
  state: EngineState | undefined,
  sheet: WalletSheet | undefined,
): boolean {
  if (!state || state.account || state.signIn) return false
  return sheet?.kind === "firstRun" || sheet?.kind === "welcomeBack"
}

/** What the app runs while the demo does, in place of the wallet page and the phone's look. */
export interface DemoSession {
  engine: EngineClient
  /** Starts as the phone's look and changes in memory alone, so the phone keeps the look it had. */
  appearance: Appearance
}

/** The demo, starting from the phone's look, which `show` draws as the app does. */
export function startDemo(
  look: AppearanceChoice,
  show: (choice: AppearanceChoice) => void,
  clock?: DemoClock,
): DemoSession {
  return {
    engine: createDemoEngineClient(clock),
    appearance: createAppearance(
      { appearance: () => JSON.stringify(look), setAppearance: () => undefined },
      show,
    ),
  }
}
