import { fixed, type Balances } from "@obsidion/front-core"
import { activeNamespace, switchSession, type Session } from "../../src/session/session"
import { pageSessionDeps, type Page } from "../../src/app/sessionDeps"
import { testCore, testPage } from "./page"

/** What a screen reads from the session beside its stores; each a fake of the real value. */
export interface SessionValues {
  auth?: unknown
  wallet?: unknown
  contractService?: unknown
  account?: unknown
  token?: unknown
  teeSigner?: unknown
  savings?: unknown
  balances?: Pick<Balances, "view" | "records">
  sipaProcessingObserver?: unknown
  sipaAddresses?: unknown
  fundDeposit?: unknown
  sipaKeys?: unknown
  sipaDiscovery?: unknown
  sipaPipeline?: unknown
  accountRecord?: unknown
  contacts?: unknown
  backupRotations?: unknown
  backupNudges?: unknown
  sweepFee?: unknown
  registrationSchedule?: unknown
  receiveCodes?: unknown
  railPending?: unknown
}

/** Values the session holds as they are, not as resources. */
const PLAIN = new Set([
  "auth",
  "balances",
  "sipaProcessingObserver",
  "sipaAddresses",
  "fundDeposit",
  "sipaPipeline",
  "accountRecord",
  "contacts",
  "backupRotations",
  "backupNudges",
  "receiveCodes",
  "railPending",
])

const isResource = (value: unknown) => typeof value === "object" && !!value && "demand" in value

/**
 * A test page, `over` in place, whose `switchTo` opens real sessions. `testPage` stubs it, so it
 * imports no app graph.
 */
export function sessionPage(auth?: unknown, over: Partial<Page> = {}): Page {
  const page: Page = {
    ...testPage(auth),
    ...over,
    switchTo: (namespace, handoff) => switchSession(namespace, pageSessionDeps(page), handoff),
  }
  return page
}

/**
 * Makes the committed namespace's real session current, with each given value in place of its
 * resource, ready from the start; a resource given stands as it is. A value left out keeps the
 * session's own resource.
 */
export function openTestSession(values: SessionValues = {}): Session {
  const session = sessionPage(values.auth).switchTo(activeNamespace(testCore().device))
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue
    Object.defineProperty(session, name, {
      configurable: true,
      value: PLAIN.has(name) || isResource(value) ? value : fixed(name, value),
    })
  }
  return session
}
