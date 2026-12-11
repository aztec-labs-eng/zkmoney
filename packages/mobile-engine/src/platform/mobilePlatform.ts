import { Barretenberg } from "@aztec-foundation/bb.js"
import { createLogger } from "@aztec-labs/foundation/log"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { bestEffort, toFailure, WalletError } from "@obsidion/core/errors"
import {
  frontAskRules,
  stageIdentity,
  type DatabaseBackend,
  type PlatformErrors,
  type PlatformProvers,
  type PlatformTelemetry,
  type ReadonlyStore,
  type TabStash,
  type Usage,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { browserGoldenTicketProver, pageNoirWasm } from "@obsidion/front-core/noir"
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
export function absent<T extends object>(capability: string, present: Partial<NoInfer<T>> = {}): T {
  return new Proxy(present, {
    get(held, member) {
      if (member in held) return held[member as keyof typeof held]
      // Not a promise, and nothing for a logger to call.
      if (member === "then" || typeof member === "symbol") return undefined
      return refuse(`${capability}.${member}`)
    },
  }) as T
}

/** A tab's stash for the page's life, in memory alone: a reload starts it empty. */
export function memoryTabStash(): TabStash {
  const held = new Map<string, string>()
  return {
    get: (key) => held.get(key) ?? null,
    set: (key, value) => void held.set(key, value),
    remove: (key) => void held.delete(key),
  }
}

/**
 * The page logs what a web screen would show: the app words a request's failure itself, and its
 * Report sends the reply's failure (`sendReport`). A report a flow sends goes as the web's does.
 */
function pageErrors(usage: Pick<Usage, "report">, origin: string): PlatformErrors {
  return {
    logoutFailed: (error) => log.error(`sign-out failed: ${toFailure(error).code}`),
    passkeyMismatch: () => new WalletError("passkey.unasked", "another passkey answered"),
    report: (error, context) => log.error(`${context}: ${toFailure(error).code}`),
    send: (report) => usage.report({ ...report, origin }),
    message: (error) => toFailure(error).code,
    words: () => undefined,
  }
}

/**
 * The web wallet's events, through the page's usage sends. The page is the app's one tab, and a
 * sign-out reloads it, so a count once per tab starts again then. The app has no passkey ceremony
 * the page could time, and reports no backup passkey's sign-in.
 */
function pageTelemetry(usage: Usage): PlatformTelemetry {
  const asked = new Set<string>()
  const firstInPage = (key: string) => !asked.has(key) && !!asked.add(key)
  return {
    keyCommitted: () => {},
    event: (name, props) => usage.event(name, props),
    onboardingEvent: (name, props) => usage.signupEvent(name, props),
    analyticsEnabled: () => usage.enabled(),
    paylinkEvent: (event) => usage.paylinkEvent(event),
    landing: (page) => {
      if (firstInPage("landing_viewed")) usage.signupEvent("landing_viewed", { page })
    },
    firstInTab: firstInPage,
    firstInPage,
    signingFlow: () => () => {},
    backupSignIn: () => {},
  }
}

/** The log the PXE's prover passes bb.js, so its lines read as the prover's. */
const proverLog = createLogger("pxe:prover")

/**
 * The page's golden ticket prover, on bb.js's proving instance for the page. Without the app's
 * native prover, the PXE's own prover starts that instance with the same options, and the two share
 * it. With it, nothing else proves with bb.js, so the last proof in flight lets the instance go
 * rather than hold its memory for the page's life, and a start waits for that release. A warm that
 * no proof follows keeps it.
 */
function pageProvers(
  telemetry: PlatformTelemetry,
  now: () => number,
  nativeProver: boolean,
): PlatformProvers {
  let releasing: Promise<unknown> | undefined
  const backend = async () => {
    await releasing
    return Barretenberg.initSingleton({ logger: proverLog.verbose })
  }
  const prover = browserGoldenTicketProver(pageNoirWasm(), backend, telemetry, now)
  if (!nativeProver) return { goldenTicket: prover }
  let proving = 0
  return {
    goldenTicket: {
      ...prover,
      async prove(inputs) {
        proving++
        try {
          return await prover.prove(inputs)
        } finally {
          if (--proving === 0) {
            releasing = bestEffort("unknown", Barretenberg.destroySingleton())
            await releasing
          }
        }
      },
    },
  }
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

/**
 * The web's passkey records, which the page keeps none of. Each member is named, so a member a
 * sync adds to front-core's `IdentityMap` fails the typecheck until the page answers or refuses it.
 */
const identityMap: WalletPlatform["identityMap"] = {
  candidates: refuse("identityMap.candidates"),
  retiredCandidates: refuse("identityMap.retiredCandidates"),
  usertagFor: refuse("identityMap.usertagFor"),
  walletKeysFor: refuse("identityMap.walletKeysFor"),
  // The app keeps no record of its passkey, so a registration's recovery entries carry none of its facts.
  authenticatorFor: () => undefined,
  backupRecordFor: refuse("identityMap.backupRecordFor"),
  // The app makes no backup passkey, so a registration installs the account's passkey alone.
  accountBackupFor: () => undefined,
  hasOpeningBreadcrumb: refuse("identityMap.hasOpeningBreadcrumb"),
  userHandleFor: refuse("identityMap.userHandleFor"),
  rememberUsertag: refuse("identityMap.rememberUsertag"),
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
  /** Where the page's events and the reports a flow sends go. */
  usage: Usage
  /** The page's own origin, whose scripts' frames a report keeps. */
  origin: string
  /** The app proves transactions natively, so the PXE never starts bb.js's proving instance. */
  nativeProver: boolean
}

/** The engine's platform in the app's web view. */
export function mobilePlatform(deps: MobilePlatformDeps): WalletPlatform {
  const { network, databaseBackend, visible, pace, now, linkOrigin, usage, origin, nativeProver } =
    deps
  const telemetry = pageTelemetry(usage)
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
    // The page is the app's one tab. A paylink's claim keeps its reads in the tab's stash, and a
    // sign-up the @tag it drew.
    storage: absent("storage", { tabStash: memoryTabStash() }),
    generations: absent("generations"),
    sourceChainOpener: () => refuse("sourceChainOpener"),
    startProver: refuse("startProver"),
    errors: pageErrors(usage, origin),
    telemetry,
    provers: pageProvers(telemetry, now, nativeProver),
    links: {
      origin: linkOrigin,
      linkHost: false,
      requestOrigin: () => linkOrigin,
    },
    identityMap,
    authErrors: absent("authErrors"),
    l1Wallet: absent("l1Wallet"),
    l1: absent("l1"),
    registrationAsks,
  }
}
