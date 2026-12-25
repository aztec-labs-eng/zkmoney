import { fixed, memoryStore, rotationView, type Balances, type Session } from "@obsidion/front-core"
import {
  accountKeys,
  readKeysOnDone,
  type AccountKeyReads,
} from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import { backupChainReads } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"
import { activeNamespace, switchSession } from "../../src/session/session"
import { pageSessionDeps, type Page } from "../../src/app/sessionDeps"
import { testCore, testPage } from "./page"
import type { WebWalletConfig } from "../../src/config/env"
import type { PrimedReads } from "@obsidion/front-core"
import { fakeCapacityOn, type CapacityFake } from "./fakeCapacity"
import { movePrices } from "@obsidion/wallet-features/flows/savings/movePrice"

/** What a screen reads from the session beside its stores; each a fake of the real value. */
export interface SessionValues {
  auth?: unknown
  /** The page's config; the sandbox default otherwise. */
  config?: WebWalletConfig
  /** What the page's reads start from in place of the manifest. */
  primed?: PrimedReads
  /** The page's wall clock; a ticking one otherwise. */
  wallClock?: Page["wallClock"]
  /** The page's sponsor reads given here; the page's own otherwise. */
  sponsors?: Partial<Page["sponsors"]>
  /** The page's identity generations read; the page's own otherwise. */
  oxideGenerations?: Page["oxideGenerations"]
  /** The page's read of an account's installed keys; the page's own otherwise. */
  readAuthKeys?: Page["readAuthKeys"]
  /** The key list's front-core reads; the real ones otherwise. */
  keyReads?: AccountKeyReads
  wallet?: unknown
  contractService?: unknown
  account?: unknown
  token?: unknown
  teeSigner?: unknown
  savingsLine?: unknown
  moveQuote?: unknown
  moveCommands?: unknown
  balances?: Pick<Balances, "view" | "records">
  /** Main's token row, a store. */
  mainToken?: unknown
  sipaProcessingObserver?: unknown
  sipaAddresses?: unknown
  fundDeposit?: unknown
  sipaKeys?: unknown
  sipaDiscovery?: unknown
  sipaPipeline?: unknown
  accountRecord?: unknown
  contacts?: unknown
  backupRotations?: unknown
  sweepFee?: unknown
  registrationSchedule?: unknown
  receiveCodes?: unknown
  railPending?: unknown
  withdrawalCapacity?: unknown
  sponsoredAllowance?: unknown
  /** The account's zkPassport credential, a Query; null for a visitor. */
  credential?: unknown
  fasterOffer?: unknown
  backupAddRelease?: unknown
  backupPasskeyDeps?: unknown
  backupRotation?: unknown
  /** The session's Operations, shared with flow deps that write them. */
  operations?: unknown
  vaultSwapTargets?: unknown
  vaultSwapQuote?: unknown
  /** The account's XMTP client, built from the start. */
  xmtpClient?: unknown
  /** The page's capacity stores and active key; the network's otherwise. */
  capacity?: CapacityFake
}

/** Values the session holds as they are, not as services. */
const PLAIN = new Set([
  "auth",
  "balances",
  "mainToken",
  "savingsLine",
  "moveQuote",
  "sipaProcessingObserver",
  "sipaAddresses",
  "fundDeposit",
  "sipaPipeline",
  "accountRecord",
  "contacts",
  "backupRotations",
  "receiveCodes",
  "railPending",
  "withdrawalCapacity",
  "sponsoredAllowance",
  "credential",
  "fasterOffer",
  "backupAddRelease",
  "backupPasskeyDeps",
  "backupRotation",
  "operations",
  "vaultSwapTargets",
  "vaultSwapQuote",
])

/** Services the session builds once something asks: a value stands as the one each builds. */
const ASKED = new Set(["sipaDiscovery"])

const isService = (value: unknown) => typeof value === "object" && !!value && "ready" in value

/**
 * A test page, `over` in place, whose `switchTo` opens real sessions. `testPage` stubs it, so it
 * imports no app graph.
 */
export function sessionPage(auth?: unknown, over: Partial<Page> = {}, primed?: PrimedReads): Page {
  const page: Page = {
    ...testPage(auth, over.config, primed),
    ...over,
    switchTo: (namespace, handoff) => switchSession(namespace, pageSessionDeps(page), handoff),
  }
  return page
}

/**
 * Makes the committed namespace's real session current, with each given value in place of its
 * service, ready from the start; a service given stands as it is. A value left out keeps the
 * session's own service.
 */
export function openTestSession(values: SessionValues = {}): Session {
  const page = sessionPage(
    values.auth,
    {
      ...(values.config && { config: values.config }),
      ...(values.wallClock && { wallClock: values.wallClock }),
    },
    values.primed,
  )
  if (values.capacity) fakeCapacityOn(page, values.capacity)
  const session = page.switchTo(activeNamespace(testCore().device))
  for (const [name, value] of Object.entries(values)) {
    if (
      value === undefined ||
      [
        "config",
        "primed",
        "wallClock",
        "capacity",
        "sponsors",
        "oxideGenerations",
        "readAuthKeys",
        "keyReads",
      ].includes(name)
    )
      continue
    Object.defineProperty(session, name, {
      configurable: true,
      value:
        PLAIN.has(name) || isService(value)
          ? value
          : ASKED.has(name)
          ? () => fixed(name, value)
          : fixed(name, value),
    })
  }
  // A wallet given as a value names the page's rollup, as the built wallet does.
  const networkId = (values.wallet as { networkId?: unknown } | undefined)?.networkId
  if (typeof networkId === "string")
    Object.defineProperty(session, "page", {
      configurable: true,
      value: { ...session.page, networkId: memoryStore(networkId).readonly },
    })
  const pageOver = {
    ...(values.sponsors && { sponsors: { ...session.page.sponsors, ...values.sponsors } }),
    ...(values.oxideGenerations && { oxideGenerations: values.oxideGenerations }),
    ...(values.readAuthKeys && { readAuthKeys: values.readAuthKeys }),
  }
  if (Object.keys(pageOver).length)
    Object.defineProperty(session, "page", {
      configurable: true,
      value: { ...session.page, ...pageOver },
    })
  // The session's own reads see its own services, not the values given here.
  const keys = accountKeys(session.page.query, session, values.keyReads)
  Object.defineProperty(session, "accountKeys", { configurable: true, value: keys })
  Object.defineProperty(session, "backupChainReads", {
    configurable: true,
    value: backupChainReads(session.page.query, session),
  })
  readKeysOnDone(keys, rotationView(session), session.identity)
  // The sheet's price reads the quotes given here, as the session's own reads its own.
  if (values.moveQuote || values.vaultSwapQuote)
    Object.defineProperty(session, "movePrice", {
      configurable: true,
      value: movePrices(session.page.query, session),
    })
  return session
}
