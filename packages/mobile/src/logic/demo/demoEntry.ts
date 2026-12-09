import {
  createAppearance,
  type Appearance,
  type AppearanceChoice,
} from "../appearance/appearance.ts"
import type { EngineClient, UnlockMethod, WalletState } from "../engineClient/engineClient.ts"
import type { WalletSheet } from "../walletFirst/walletFirst.ts"
import { followSends, type Sends } from "../payment/sends.ts"
import { createDemoEngineClient, type DemoClock } from "./demoEngine.ts"

/** How the way in opens the demo: a hold on its sheet's head, or a link under its buttons. */
export type DemoEntry = { kind: "hold"; ms: number } | { kind: "link" }

/**
 * The way in's entry to the demo, which the App Review notes describe: press and hold the sheet's
 * title for 2 seconds, then let go. `{ kind: "link" }` shows a Try the demo link in its place.
 */
export const DEMO_ENTRY: DemoEntry = { kind: "hold", ms: 2_000 }

/**
 * Every sheet the way in shows while nobody is signed in and no sign-in runs opens the demo: a
 * first run's, Welcome back, No wallet for this passkey and No zk.money passkey on this phone, so a
 * reviewer who tapped Log in first still finds it. A page that holds an account or runs a sign-in
 * never offers it, so the demo never takes an account's place. A page that hasn't posted its first
 * state counts as neither, though no sheet shows before it has.
 */
export function offersDemo(
  state: WalletState | undefined,
  sheet: WalletSheet | undefined,
): boolean {
  return !!sheet && !state?.account && !state?.signIn
}

/** What the app runs while the demo does, in place of the wallet page and the phone's look. */
export interface DemoSession {
  engine: EngineClient
  /** The pay sheet's ask on the demo's engine. */
  sends: Sends
  /** Starts as the phone's look and changes in memory alone, so the phone keeps the look it had. */
  appearance: Appearance
}

/**
 * The demo, starting from the phone's look, which `show` draws as the app does. `unlockMethod` is
 * how the phone checks its owner, which the demo's Settings names as the app's does.
 */
export function startDemo(
  look: AppearanceChoice,
  show: (choice: AppearanceChoice) => void,
  clock?: DemoClock,
  unlockMethod?: () => UnlockMethod | undefined,
): DemoSession {
  const engine = createDemoEngineClient(clock, unlockMethod)
  return {
    engine,
    // The demo's passkey is no phone's, so its payments need not wait for the app in front.
    sends: followSends(engine, { inFront: () => true, subscribe: () => () => undefined }),
    appearance: createAppearance(
      { appearance: () => JSON.stringify(look), setAppearance: () => undefined },
      show,
    ),
  }
}
