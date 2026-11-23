/** The page's platform, built from the browser: OPFS, the tab's visibility and start, its theme. */
import type { Pace } from "@obsidion/core/cadence"
import type { ReadonlyStore, WalletPlatform } from "@obsidion/front-core"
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

/** The browser's platform, and the page's theme, which only the web wallet's views read. */
export interface BrowserPlatform extends WalletPlatform {
  theme: PageTheme
}

/** The tab's platform on `network`, its polls on `pace`. */
export function browserPlatform(network: Network, pace: Pace): BrowserPlatform {
  return {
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
