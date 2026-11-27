import { createLogger } from "@aztec-labs/foundation/log"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  walletExitChannel,
  type DatabaseBackend,
  type L1Exits,
  type PlatformErrors,
  type PlatformL1Wallet,
  type PlatformTelemetry,
  type ReadonlyStore,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { NodeContractServiceStorage } from "@obsidion/sdk"
import type { PublicClient } from "viem"

const log = createLogger("mobile-engine:platform")

/** A call no flow the page runs makes: it fails with a code instead of a TypeError. */
export const refuse =
  (what: string) =>
  (..._args: unknown[]): never => {
    throw new WalletError("invariant", `the mobile page has no ${what}`)
  }

/** A capability of the web's host that no flow the page runs asks for: each member refuses. */
// ponytail: one refusal for a whole capability; give a member its own entry once a mobile flow
// needs it.
function absent<T extends object>(capability: string, present: Partial<NoInfer<T>> = {}): T {
  return new Proxy(present, {
    get(held, member) {
      if (member in held) return held[member as keyof typeof held]
      // Not a promise, and nothing for a logger to call.
      if (member === "then" || typeof member === "symbol") return undefined
      return refuse(`${capability}.${member}`)
    },
  }) as T
}

/** The page logs what a web screen would show: the app words a request's failure itself. */
const errors: PlatformErrors = {
  logoutFailed: (error) => log.error(`sign-out failed: ${toFailure(error).code}`),
  // A page serves one account, and a sign-out reloads it.
  sessionChanged: () => new WalletError("invariant", "the session changed"),
  passkeyMismatch: () => new WalletError("passkey.unasked", "another passkey answered"),
  report: (error, context) => log.error(`${context}: ${toFailure(error).code}`),
  notice: ({ title }) => log.warn(title),
  send: async () => false,
  message: (error) => toFailure(error).code,
  words: () => undefined,
}

/** The page sends no analytics. */
const telemetry: PlatformTelemetry = {
  keyCommitted: () => {},
  event: () => {},
  onboardingEvent: () => {},
  analyticsEnabled: () => false,
  paylinkEvent: () => {},
  landing: () => {},
  failureCode: (error) => toFailure(error).code,
  firstInTab: () => false,
  firstInPage: () => false,
  lapTimer: () => {
    let last = performance.now()
    return () => {
      const at = performance.now()
      const lap = at - last
      last = at
      return lap
    }
  },
  signingFlow: () => () => {},
  backupSignIn: () => {},
}

export interface MobilePlatformDeps {
  network: Network
  /** The wallet database the page opened beside the PXE's. */
  databaseBackend: DatabaseBackend
  visible: ReadonlyStore<boolean>
  pace: Pace
  now: () => number
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** The wallet the app connected. A plain browser has none. */
  l1Wallet?: PlatformL1Wallet
  l1ChainId: number
  /** Polls an exit's receipt: a wallet behind WalletConnect may answer no reads. */
  l1PublicClient: PublicClient
}

/** The engine's platform in the app's web view. */
export function mobilePlatform(deps: MobilePlatformDeps): WalletPlatform {
  const { network, databaseBackend, visible, pace, now, linkOrigin, l1Wallet } = deps
  // ponytail: no helper page in the app; the connected wallet is the only exit.
  const l1 = absent<L1Exits>("l1", {
    viaHelperPage: () => false,
    ...(l1Wallet && {
      walletChannel: (opts) =>
        walletExitChannel(l1Wallet, {
          chainId: deps.l1ChainId,
          publicClient: deps.l1PublicClient,
          pace,
          ...opts,
        }),
    }),
  })
  return {
    databaseBackend,
    // An artifact memo for the page's life: every address comes from the profile at each boot.
    contractStorage: new NodeContractServiceStorage(network),
    visible,
    pace,
    now,
    startedAt: performance.timeOrigin,
    passkey: absent("passkey", {
      // The account's signer throws this when the person closes the passkey sheet.
      isCancelled: (error) => error instanceof WalletError && error.code === "aborted",
    }),
    session: absent("session"),
    navigation: absent("navigation"),
    storage: absent("storage"),
    generations: absent("generations"),
    sourceChainOpener: () => refuse("sourceChainOpener"),
    startProver: refuse("startProver"),
    errors,
    telemetry,
    messaging: { broadcaster: () => null, unavailableCode: () => "messaging.unsupported" },
    provers: absent("provers"),
    googleSignIn: absent("googleSignIn"),
    proofSealer: () => absent("proofSealer"),
    links: {
      origin: linkOrigin,
      linkHost: false,
      emailLocked: false,
      requestOrigin: () => linkOrigin,
    },
    identityMap: absent("identityMap"),
    authErrors: absent("authErrors"),
    l1Wallet: l1Wallet ?? absent("l1Wallet"),
    l1,
    registrationAsks: absent("registrationAsks"),
  }
}
