import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { saveWalletIdentity } from "../../../src/session/account"
import { rememberRegistrationRoute } from "../../../src/features/registration/registrationFunnel"
import { getPendingStore } from "../../../src/features/registration/webRegistration"
import {
  ACCOUNT,
  L2_ADDRESS,
  SIPA,
  pendingRecord,
  resetRegistrationStores,
} from "../../support/registrationFixtures"
import { seedBootConfig } from "../../support/seedBootConfig"
import { holdAtSipa } from "../../support/sipaDeposits"

await seedBootConfig()
const { getConfig } = await import("../../../src/config/env")

const { activeNamespace, closeSession, switchSession } = await import(
  "../../../src/session/session"
)
const { pageSessionDeps } = await import("../../../src/app/sessionDeps")
const { useOwedRegistration } = await import("../../../src/features/onboarding/owedRegistration")

let owed: ReturnType<typeof useOwedRegistration>
function Probe() {
  owed = useOwedRegistration()
  return null
}

let root: Root
let unwatch = () => {}
beforeEach(async () => {
  resetRegistrationStores()
  const { withdrawals } = switchSession(activeNamespace(), pageSessionDeps)
  unwatch = withdrawals.list.subscribe(() => {})
  await withdrawals.all()
  await getPendingStore().load()
  root = createRoot(document.createElement("div"))
})
afterEach(async () => {
  await act(async () => root.unmount())
  unwatch()
  closeSession()
})

describe("useOwedRegistration", () => {
  it("asks for the check on an admitting deposit only once its record is funded", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, pendingRecord({ l1ChainId: getConfig().l1ChainId }))
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    rememberRegistrationRoute("taga", "random")
    await holdAtSipa(SIPA, 10n ** 21n)
    await act(async () => root.render(<Probe />))
    // The deposit screen spots it first.
    expect(owed).toMatchObject({ needsCheck: false })

    await act(async () => void (await getPendingStore().upsert(ACCOUNT, { phase: "funded" })))
    expect(owed).toMatchObject({ needsCheck: true })
  })
})
