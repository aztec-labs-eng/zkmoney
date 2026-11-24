/**
 * The page's platform, built from the browser: OPFS, the tab's visibility and start, its theme, and
 * the host the app composes over its session and screens.
 */
import type { Pace } from "@obsidion/core/cadence"
import type { PasskeyPolicy, ReadonlyStore, WalletPlatform } from "@obsidion/front-core"
import type { LaptopCreation, PhoneReach, SheetReopen, SignUpChoice } from "@obsidion/passkey-web"
import type { Network } from "@obsidion/sdk"
import { BrowserContractServiceStorage } from "./contracts/BrowserContractServiceStorage"
import { pageTheme, type PageTheme } from "./storage/theme"
import { opfsBackend } from "./storage/walletStorage"

/** Whether the tab is shown: the page's polls pause while it is not. */
export const documentVisible: ReadonlyStore<boolean> = {
  get: () => document.visibilityState === "visible",
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}

/** The browser passkey policy's own terms, which the wallet's flows hand back to its screens. */
export type BrowserPasskey = {
  reach: PhoneReach
  creation: LaptopCreation
  choice: SignUpChoice
  reopen: SheetReopen
}

/** The browser's platform, and the page's theme, which only the web wallet's views read. */
export interface BrowserPlatform extends WalletPlatform {
  theme: PageTheme
  passkey: PasskeyPolicy<BrowserPasskey>
}

/** What the app composes over its session holder, screens and copy, and hands the platform. */
export type BrowserHost = Pick<
  BrowserPlatform,
  "passkey" | "session" | "navigation" | "storage" | "errors" | "telemetry" | "links"
>

/** The tab's platform on `network`, its polls on `pace`, over the app's `host`. */
export function browserPlatform(network: Network, pace: Pace, host: BrowserHost): BrowserPlatform {
  return {
    ...host,
    databaseBackend: opfsBackend,
    contractStorage: new BrowserContractServiceStorage(network),
    visible: documentVisible,
    pace,
    now: Date.now,
    // The gate moves the page's active start once the tab is ready; the demo and the tests keep it.
    startedAt: performance.timeOrigin,
    theme: pageTheme(
      document.documentElement,
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'),
    ),
  }
}
