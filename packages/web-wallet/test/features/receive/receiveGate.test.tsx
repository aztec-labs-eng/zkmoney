/** Receive's gate over a real session: an account whose registrations can't be read reaches Receive, which shows that. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { memoryStore, type PendingRegistrationRecord, type RecordSet } from "@obsidion/front-core"
import { afterEach, beforeEach, expect, it } from "vitest"
import { checkUpgradeLock } from "@obsidion/wallet-features/flows/migration/upgradeLock"
import { setUpgradeStatus } from "@obsidion/wallet-features/flows/migration/upgradeStatus"
import { ActionGate } from "../../../src/App"
import { platformStorage } from "../../../src/platform/storage/platformStorage"
import { setIdentity } from "../../support/identity"
import { closeTestSession, defaultConfig, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const ACCOUNT = "0xabc"
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  await checkUpgradeLock({ config: defaultConfig, platform: { storage: platformStorage } }, ACCOUNT)
  const session = openTestSession()
  await setIdentity({ address: ACCOUNT, handle: "taga" })
  setUpgradeStatus({ state: "none", registration: false })
  Object.defineProperty(session, "registrations", {
    configurable: true,
    value: {
      ...session.registrations,
      view: memoryStore<RecordSet<PendingRegistrationRecord>>({
        records: [],
        loaded: false,
        failed: true,
      }).readonly,
    },
  })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  closeTestSession()
  host.remove()
})

const mount = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/receive"]}>
        <Routes>
          <Route path="/" element={<div data-testid="home" />} />
          <Route element={<ActionGate action="receive" />}>
            <Route path="receive" element={<div data-testid="receive" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    ),
  )

it("opens Receive while the registrations can't be read", async () => {
  await mount()
  expect(host.querySelector('[data-testid="receive"]')).not.toBeNull()
})
