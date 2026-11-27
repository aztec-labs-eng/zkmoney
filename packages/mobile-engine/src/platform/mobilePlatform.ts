import { createLogger } from "@aztec-labs/foundation/log"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  frontAskRules,
  stageIdentity,
  type DatabaseBackend,
  type PlatformErrors,
  type PlatformTelemetry,
  type ReadonlyStore,
  type TabStash,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { NodeContractServiceStorage } from "@obsidion/sdk"

const log = createLogger("mobile-engine:platform")

/** A call no flow the page runs makes: it fails with a code instead of a TypeError. */
export const refuse =
  (what: string) =>
  (..._args: unknown[]): never => {
    throw new WalletError("invariant", `the mobile page has no ${what}`)
  }

/** Where the page keeps the records of the account at `address`. */
export const accountPrefix = (address: string) => `activity/${address}/`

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
  firstInTab: () => false,
  firstInPage: () => false,
  signingFlow: () => () => {},
  backupSignIn: () => {},
}

/** This build's registration asks: the build's figures, else core's constants. */
const registrationAsks = frontAskRules({
  earned_tag: {
    name: "VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL",
    read: () => import.meta.env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL,
  },
  standard: {
    name: "VITE_REGISTRATION_ASK_DEPOSIT_TOTAL",
    read: () => import.meta.env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL,
  },
})

/** What the page keeps for its own life: the app has no tabs, and a restart opens a new page. */
function pageStash(): TabStash {
  const held = new Map<string, string>()
  return {
    get: (key) => held.get(key) ?? null,
    set: (key, value) => void held.set(key, value),
    remove: (key) => void held.delete(key),
  }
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
}

/** The engine's platform in the app's web view. */
export function mobilePlatform(deps: MobilePlatformDeps): WalletPlatform {
  const { network, databaseBackend, visible, pace, now, linkOrigin } = deps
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
    session: absent("session", {
      // The page's Session is the account's: it holds the account's key.
      saveIdentity: (page, identity) =>
        page.database.write(async (w) =>
          stageIdentity(w, accountPrefix(identity.address), identity),
        ),
    }),
    navigation: absent("navigation"),
    storage: absent("storage", { tabStash: pageStash() }),
    generations: absent("generations"),
    sourceChainOpener: () => refuse("sourceChainOpener"),
    startProver: refuse("startProver"),
    errors,
    telemetry,
    messaging: { broadcaster: () => null, unavailableCode: () => "messaging.unsupported" },
    provers: absent("provers"),
    links: {
      origin: linkOrigin,
      linkHost: false,
      requestOrigin: () => linkOrigin,
    },
    identityMap: absent("identityMap"),
    authErrors: absent("authErrors"),
    l1Wallet: absent("l1Wallet"),
    l1: absent("l1"),
    registrationAsks,
  }
}
