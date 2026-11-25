/**
 * The page's platform, built from the browser: OPFS, the tab's visibility and start, its theme, its
 * passkey identity map and auth errors, and the host the app composes over its session and screens.
 */
import type { Pace } from "@obsidion/core/cadence"
import type {
  AuthErrors,
  IdentityMap,
  PasskeyPolicy,
  PlatformProvers,
  PlatformTelemetry,
  ReadonlyStore,
  SourceGenerations,
  WalletPlatform,
} from "@obsidion/front-core"
import { pubkeyToR1KeyArg } from "@obsidion/front-core"
import type {
  AccountKey,
  LaptopCreation,
  PasskeyTelemetry,
  PhoneReach,
  SheetReopen,
  SignUpChoice,
} from "@obsidion/passkey-web"
import { base64UrlToBytes } from "@obsidion/passkey-web"
import type { Network } from "@obsidion/sdk"
import { bytesToHex, type Hex } from "viem"
import { HintedKeyMismatchError, mismatchVerdictOf, observedOf } from "./auth/WebAlphaAuthService"
import {
  accountBackupFor,
  authenticatorFor,
  hasOpeningBreadcrumb,
  listRetiredUsertagCandidates,
  listUsertagCandidates,
  usertagFor,
  walletKeysFor,
} from "./auth/WebPasskeyIdentityMap"
import { proverBackend } from "./barretenberg"
import type { RootSignerAuth } from "./rootSigner"
import { BrowserContractServiceStorage } from "./contracts/BrowserContractServiceStorage"
import { browserGoldenTicketProver } from "./goldenTicketProver"
import { browserGoogleSignIn } from "./googleRelay"
import { MskWebCryptoProvider } from "./storage/MskWebCryptoProvider"
import type { NoirWasm } from "./noirProver"
import { pageTheme, type PageTheme } from "./storage/theme"
import { opfsBackend } from "./storage/walletStorage"
import { WebZkJwtProver } from "./zkJwtProver"

/** Whether the tab is shown: the page's polls pause while it is not. */
export const documentVisible: ReadonlyStore<boolean> = {
  get: () => document.visibilityState === "visible",
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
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
    // The page's auth is the web auth service, which reads the identity's root key.
    (await import("./sourceChain")).sourceChain(
      page,
      active,
      current,
      historic,
      auth as typeof auth & RootSignerAuth,
    )

/** Starts the bb.js backend a local refund proves on. */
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
  | "messaging"
  | "provers"
  | "links"
  | "l1Wallet"
  | "l1"
>

/** This browser's identity map: the passkeys it opened wallets with, under each rollup. */
export const browserIdentityMap: IdentityMap<AccountKey> = {
  candidates: listUsertagCandidates,
  retiredCandidates: listRetiredUsertagCandidates,
  usertagFor,
  walletKeysFor,
  authenticatorFor,
  hasOpeningBreadcrumb,
  accountBackupFor(map, rpId, l2Address) {
    const entry = accountBackupFor(map, rpId, l2Address)
    if (!entry) return undefined
    return {
      pubkey: pubkeyToR1KeyArg(entry.pubkey),
      credentialId: bytesToHex(base64UrlToBytes(entry.credentialId)),
      envelope: entry.backup.envelope as Hex,
    }
  },
}

/** The page's circuit provers, over its witness wasm; a proof reports on `telemetry`. */
export const browserProvers = (wasm: NoirWasm, telemetry: PlatformTelemetry): PlatformProvers => ({
  zkJwt: new WebZkJwtProver(wasm),
  goldenTicket: browserGoldenTicketProver(wasm, telemetry),
})

/** Seals an account's proofs with WebCrypto, under its key for the domain. */
export const browserProofSealer: WalletPlatform["proofSealer"] = (auth, domain) =>
  new MskWebCryptoProvider(auth, domain)

/** What this browser's auth service puts on the errors a sign-in ends in. */
export const browserAuthErrors: AuthErrors = {
  mismatchVerdict: mismatchVerdictOf,
  observed: observedOf,
  isHintedKeyMismatch: (error) => error instanceof HintedKeyMismatchError,
}

/** The tab's platform on `network`, its polls on `pace`, over the app's `host`. */
export function browserPlatform(network: Network, pace: Pace, host: BrowserHost): BrowserPlatform {
  return {
    ...host,
    identityMap: browserIdentityMap,
    authErrors: browserAuthErrors,
    googleSignIn: browserGoogleSignIn,
    proofSealer: browserProofSealer,
    generations: sourceGenerations,
    sourceChainOpener: browserSourceChainOpener,
    startProver: startBrowserProver,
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
