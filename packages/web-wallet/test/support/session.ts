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

export interface SessionValues {
  auth?: unknown
  config?: WebWalletConfig
  primed?: PrimedReads
  wallClock?: Page["wallClock"]
  sponsors?: Partial<Page["sponsors"]>
  oxideGenerations?: Page["oxideGenerations"]
  readAuthKeys?: Page["readAuthKeys"]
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
  sponsoredAllowance?: unknown
  fasterOffer?: unknown
  backupAddRelease?: unknown
  backupPasskeyDeps?: unknown
  backupRotation?: unknown
  operations?: unknown
  vaultSwapTargets?: unknown
  vaultSwapQuote?: unknown
  xmtpClient?: unknown
  capacity?: CapacityFake
}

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
  "sponsoredAllowance",
  "fasterOffer",
  "backupAddRelease",
  "backupPasskeyDeps",
  "backupRotation",
  "operations",
  "vaultSwapTargets",
  "vaultSwapQuote",
])

const ASKED = new Set(["sipaDiscovery"])

const isService = (value: unknown) => typeof value === "object" && !!value && "ready" in value

export function sessionPage(auth?: unknown, over: Partial<Page> = {}, primed?: PrimedReads): Page {
  const page: Page = {
    ...testPage(auth, over.config, primed),
    ...over,
    switchTo: (namespace, handoff) => switchSession(namespace, pageSessionDeps(page), handoff),
  }
  return page
}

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
  const keys = accountKeys(session.page.query, session, values.keyReads)
  Object.defineProperty(session, "accountKeys", { configurable: true, value: keys })
  Object.defineProperty(session, "backupChainReads", {
    configurable: true,
    value: backupChainReads(session.page.query, session),
  })
  readKeysOnDone(keys, rotationView(session), session.identity)
  if (values.moveQuote || values.vaultSwapQuote)
    Object.defineProperty(session, "movePrice", {
      configurable: true,
      value: movePrices(session.page.query, session),
    })
  return session
}
