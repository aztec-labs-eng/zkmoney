import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { saveWalletIdentity } from "../../../src/session/account"
import {
  openRegistration,
  registrationCustody,
} from "../../../src/features/registration/openRegistration"
import { useOwedRegistration } from "../../../src/features/onboarding/owedRegistration"
import { rememberRegistrationRoute } from "../../../src/features/registration/registrationFunnel"
import { getPendingStore } from "../../../src/features/registration/webRegistration"
import { holdAtSipa } from "../../support/sipaDeposits"
import {
  ACCOUNT,
  L2_ADDRESS,
  SIPA,
  pendingRecord,
  resetRegistrationStores,
} from "../../support/registrationFixtures"

vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337 }),
}))

const record = pendingRecord({ l1ChainId: 31337 })

const { activeNamespace, closeSession, switchSession, session } = await import(
  "../../../src/session/session"
)

const { pageSessionDeps } = await import("../../../src/app/sessionDeps")
// The session's watchers keep the withdrawals loaded: a stage is known once they land.
let unwatch = () => {}
beforeEach(async () => {
  const { withdrawals } = switchSession(activeNamespace(), pageSessionDeps)
  unwatch = withdrawals.list.subscribe(() => {})
  await withdrawals.all()
})
afterEach(() => unwatch())
afterEach(closeSession)

beforeEach(async () => {
  resetRegistrationStores()
  localStorage.clear()
  await getPendingStore().load()
})

describe("openRegistration", () => {
  it("reads no stage owed until the withdrawals load: a ticket's burn may fund it", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, record)
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    unwatch()
    closeSession()
    switchSession(activeNamespace(), pageSessionDeps)
    expect(openRegistration()?.stage).toBeUndefined()
    const burns = await session().withdrawals.all()
    expect(openRegistration(burns)?.stage).toBe("reserved")
  })

  it("speaks only for the tag the active wallet still presents as pending", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, record)
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({
      handle: "taga",
      address: `0x${"33".repeat(32)}`,
      claimedAt: 1,
      pending: true,
    })
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({ handle: "tagb", address: L2_ADDRESS, claimedAt: 1 })
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    expect(openRegistration()?.stage).toBe("reserved")
  })
})

describe("registrationCustody", () => {
  it("names the registration's account from the pending record, before any identity is saved", async () => {
    const { sipaDeposits, withdrawals } = session()
    const custody = registrationCustody(sipaDeposits.view, withdrawals.list)
    const off = custody.subscribe(() => {})
    expect(custody.get()).toBeNull()
    await getPendingStore().upsert(ACCOUNT, {}, record)
    expect(custody.get()).toBe(L2_ADDRESS)
    await getPendingStore().close(ACCOUNT, "confirmed")
    expect(custody.get()).toBeNull()
    off()
  })
})

describe("useOwedRegistration", () => {
  it("asks for the check on an admitting deposit only once its record is funded", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, record)
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    rememberRegistrationRoute("taga", "random")
    await holdAtSipa(SIPA, 10n ** 21n)
    let owed: ReturnType<typeof useOwedRegistration> = null
    const root = createRoot(document.createElement("div"))
    const Probe = () => {
      owed = useOwedRegistration()
      return null
    }
    await act(async () => root.render(createElement(Probe)))
    // The deposit screen spots it first.
    expect(owed).toMatchObject({ needsCheck: false })
    await act(async () => void (await getPendingStore().upsert(ACCOUNT, { phase: "funded" })))
    expect(owed).toMatchObject({ needsCheck: true })
    await act(async () => root.unmount())
  })
})
