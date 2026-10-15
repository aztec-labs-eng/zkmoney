/**
 * A ticket signup's address is published by its claim, which runs only on the tab holding the link
 * the signup is bound to. There no surface owes its broadcast to the ledger; anywhere else a surface
 * showing the address owes it, as for every other registration.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore } from "@obsidion/front-core"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { saveRegistrationTerms } from "../src/features/onboarding/registrationTerms"
import { stashClaimLink } from "../src/features/paylink/claimStash"
import { getBroadcastLedger, resetBroadcastsForTests } from "../src/features/broadcasts/broadcasts"
import { useOweRegistrationBroadcast } from "../src/features/broadcasts/useOweRegistrationBroadcast"
import {
  pendingRecord,
  resetRegistrationStores,
  ticketBoundTerms,
} from "./support/registrationFixtures"

vi.mock("../src/features/paylink/linkIdentity", () => ({
  linkIdentity: (fragment: string) => `id:${fragment}`,
}))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const record = pendingRecord({ broadcast: false })

function Owes() {
  useOweRegistrationBroadcast(record, true, { confirmed: true })
  return null
}

async function shown(): Promise<void> {
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Owes />))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
  await act(async () => root.unmount())
}

describe("who owes a registration's broadcast", () => {
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    resetRegistrationStores()
    resetBroadcastsForTests()
    await PendingRegistrationStore.get(webStorage).upsert(record.account, {}, record)
    await getBroadcastLedger().load()
  })

  it("a surface showing an ordinary registration's address owes it to the ledger", async () => {
    saveRegistrationTerms({ ...ticketBoundTerms(), paylinkFunded: false, paylinkId: undefined })
    await shown()
    expect(getBroadcastLedger().get(record.sipaAddress)).toMatchObject({ kind: "registration" })
  })

  it("nothing owes a ticket signup's on the tab holding its link: that claim publishes it", async () => {
    saveRegistrationTerms(ticketBoundTerms())
    stashClaimLink("paylink-frag")
    await shown()
    expect(getBroadcastLedger().get(record.sipaAddress)).toBeNull()
  })

  it("a surface showing a ticket signup's address without its link owes it, since nothing claims", async () => {
    saveRegistrationTerms(ticketBoundTerms())
    stashClaimLink("another-link")
    await shown()
    expect(getBroadcastLedger().get(record.sipaAddress)).toMatchObject({ kind: "registration" })
  })
})
