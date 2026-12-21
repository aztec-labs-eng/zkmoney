/**
 * The page's platform, built from the browser: OPFS, the tab's visibility and start, its theme, its
 * passkey identity map and auth errors, and the host the app composes over its session and screens.
 */
import type { Pace } from "@obsidion/core/cadence"
import { liveStore } from "@obsidion/front-core"
import type {
  AuthErrors,
  IdentityMap,
  Page,
  PasskeyPolicy,
  PlatformProvers,
  PlatformTelemetry,
  ReadonlyStore,
  SourceGenerations,
  WalletPlatform,
} from "@obsidion/front-core"
import type {
  AccountKey,
  LaptopCreation,
  PasskeyTelemetry,
  PhoneReach,
  SheetReopen,
  SignUpChoice,
} from "@obsidion/passkey-web"
import type { Network } from "@obsidion/sdk"
import { mismatchVerdictOf, observedOf } from "./auth/WebAlphaAuthService"
import {
  accountBackupFor,
  authenticatorFor,
  backupRecordFor,
  hasOpeningBreadcrumb,
  listRetiredUsertagCandidates,
  listUsertagCandidates,
  rememberUsertag,
  userHandleFor,
  usertagFor,
  walletKeysFor,
} from "./auth/WebPasskeyIdentityMap"
import { browserGoldenTicketProver, type NoirWasm } from "@obsidion/front-core/noir"
import { proverBackend } from "./barretenberg"
import { wallNow } from "./wallClock"
import { BrowserContractServiceStorage } from "./contracts/BrowserContractServiceStorage"
import { pageTheme, type PageTheme } from "./storage/theme"
import { opfsBackend } from "./storage/walletStorage"
import { browserZkPassport } from "./zkPassport"
import type { WebXmtpEnv } from "./xmtp/WebXmtpClient"

const shown = () => document.visibilityState === "visible"

/**
 * Whether the tab is shown: the page's polls pause while it is not. It follows the tab while
 * something subscribes, and reads the tab on each `get()` while nothing does. The boot builds one
 * per page.
 */
export function documentVisibility(): ReadonlyStore<boolean> {
  let following = false
  const followed = liveStore(true, {
    whileSubscribed(set) {
      const follow = () => set(shown())
      following = true
      follow()
      document.addEventListener("visibilitychange", follow)
      return () => {
        following = false
        document.removeEventListener("visibilitychange", follow)
      }
    },
  })
  return { get: () => (following ? followed.get() : shown()), subscribe: followed.subscribe }
}

/** The generation bundles this build serves, each loaded on its first read. */
export const sourceGenerations: SourceGenerations = {
  load: async (major) => (await import("./sourceGeneration")).loadSourceGeneration(major),
  withSigner: async (wrap, step) =>
    (await import("./sourceGeneration")).withSourceSigner(wrap, step),
}

/** Opens a retired deployment's chain, its opener loaded on the first open, as the bundles are. */
export const browserSourceChainOpener: WalletPlatform["sourceChainOpener"] =
  (page, auth) => async (active, current, historic) =>
    (await import("./sourceChain")).sourceChain(page, active, current, historic, auth)

/** A payer's messaging client under a fresh key on `env`, its module loaded on the first report. */
export const browserThrowawayMessenger =
  (env: WebXmtpEnv): NonNullable<WalletPlatform["throwawayMessenger"]> =>
  async () =>
    (await import("./xmtp/throwawayMessenger")).openThrowawayMessenger(env)

/** Starts the page's bb.js instance, which a local refund and a golden ticket proof run on. */
export const startBrowserProver = () => proverBackend()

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
  passkey: PasskeyPolicy<BrowserPasskey, Pick<PasskeyTelemetry, "begin">>
  identityMap: IdentityMap<AccountKey>
}

/** What the app composes over its session holder, screens and copy, and hands the platform. */
export type BrowserHost = Pick<
  BrowserPlatform,
  | "passkey"
  | "session"
  | "navigation"
  | "storage"
  | "errors"
  | "telemetry"
  | "provers"
  | "links"
  | "l1Wallet"
  | "l1"
  | "registrationAsks"
>

/** This browser's identity map: the passkeys it opened wallets with, under each rollup. */
export const browserIdentityMap: IdentityMap<AccountKey> = {
  candidates: listUsertagCandidates,
  retiredCandidates: listRetiredUsertagCandidates,
  usertagFor,
  walletKeysFor,
  authenticatorFor,
  backupRecordFor,
  accountBackupFor,
  hasOpeningBreadcrumb,
  userHandleFor,
  rememberUsertag,
}

/**
 * The page's circuit provers, over its witness wasm and its bb.js instance; a proof reports on
 * `telemetry`, timed on the clock of `page`, read once the page exists.
 */
export const browserProvers = (
  wasm: NoirWasm,
  telemetry: PlatformTelemetry,
  page: () => Pick<Page, "now">,
): PlatformProvers => ({
  goldenTicket: browserGoldenTicketProver(wasm, startBrowserProver, telemetry, () => page().now()),
})

/** What this browser's auth service puts on the errors a sign-in ends in. */
export const browserAuthErrors: AuthErrors = {
  mismatchVerdict: mismatchVerdictOf,
  observed: observedOf,
}

/**
 * The tab's platform on `network` and XMTP's `xmtpEnv`, its polls on `pace` while `visible`, over
 * the app's `host`.
 */
export function browserPlatform(
  { network, xmtpEnv }: { network: Network; xmtpEnv: WebXmtpEnv },
  pace: Pace,
  visible: ReadonlyStore<boolean>,
  host: BrowserHost,
): BrowserPlatform {
  return {
    ...host,
    identityMap: browserIdentityMap,
    authErrors: browserAuthErrors,
    generations: sourceGenerations,
    sourceChainOpener: browserSourceChainOpener,
    startProver: startBrowserProver,
    zkPassport: browserZkPassport(network),
    throwawayMessenger: browserThrowawayMessenger(xmtpEnv),
    databaseBackend: opfsBackend,
    contractStorage: new BrowserContractServiceStorage(network),
    visible,
    pace,
    // The page's clock: every other read of the time on the page goes through the Page's `now`.
    now: wallNow,
    // The gate moves the page's active start once the tab is ready; the demo and the tests keep it.
    startedAt: performance.timeOrigin,
    theme: pageTheme(
      document.documentElement,
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'),
    ),
  }
}
