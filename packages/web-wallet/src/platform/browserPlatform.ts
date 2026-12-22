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
import type { WebXmtpEnv } from "./xmtp/WebXmtpClient"

const shown = () => document.visibilityState === "visible"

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

export const sourceGenerations: SourceGenerations = {
  load: async (major) => (await import("./sourceGeneration")).loadSourceGeneration(major),
  withSigner: async (wrap, step) =>
    (await import("./sourceGeneration")).withSourceSigner(wrap, step),
}

export const browserSourceChainOpener: WalletPlatform["sourceChainOpener"] =
  (page, auth) => async (active, current, historic) =>
    (await import("./sourceChain")).sourceChain(page, active, current, historic, auth)

export const browserThrowawayMessenger =
  (env: WebXmtpEnv): NonNullable<WalletPlatform["throwawayMessenger"]> =>
  async () =>
    (await import("./xmtp/throwawayMessenger")).openThrowawayMessenger(env)

export const startBrowserProver = () => proverBackend()

export type BrowserPasskey = {
  reach: PhoneReach
  creation: LaptopCreation
  choice: SignUpChoice
  reopen: SheetReopen
}

export interface BrowserPlatform extends WalletPlatform {
  theme: PageTheme
  passkey: PasskeyPolicy<BrowserPasskey, Pick<PasskeyTelemetry, "begin">>
  identityMap: IdentityMap<AccountKey>
}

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

export const browserProvers = (
  wasm: NoirWasm,
  telemetry: PlatformTelemetry,
  page: () => Pick<Page, "now">,
): PlatformProvers => ({
  goldenTicket: browserGoldenTicketProver(wasm, startBrowserProver, telemetry, () => page().now()),
})

export const browserAuthErrors: AuthErrors = {
  mismatchVerdict: mismatchVerdictOf,
  observed: observedOf,
}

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
    throwawayMessenger: browserThrowawayMessenger(xmtpEnv),
    databaseBackend: opfsBackend,
    contractStorage: new BrowserContractServiceStorage(network),
    visible,
    pace,
    now: wallNow,
    startedAt: performance.timeOrigin,
    theme: pageTheme(
      document.documentElement,
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'),
    ),
  }
}
