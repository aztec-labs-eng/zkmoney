/**
 * A ticket-funded registration's address is published by its claim batch, so no surface owes its
 * broadcast to the ledger; every other registration's surfaces still do.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it } from "vitest"
import { PendingRegistrationStore } from "@obsidion/front-core"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { saveRegistrationTerms } from "../src/features/onboarding/registrationTerms"
import { getBroadcastLedger, resetBroadcastsForTests } from "../src/features/broadcasts/broadcasts"
import { useOweRegistrationBroadcast } from "../src/features/broadcasts/useOweRegistrationBroadcast"
import {
  pendingRecord,
  resetRegistrationStores,
  ticketBoundTerms,
} from "./support/registrationFixtures"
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

  it("nothing owes a ticket-funded registration's: its claim publishes it", async () => {
    saveRegistrationTerms(ticketBoundTerms())
    await shown()
    expect(getBroadcastLedger().get(record.sipaAddress)).toBeNull()
  })
})
