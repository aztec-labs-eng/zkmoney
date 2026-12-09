// The phone's paylink ticket keys outlive the page that saved them, as the web's do.
import {
  beginTicketSignupAccount,
  completeTicketSignupAccount,
  loadTicketSignupAccount,
  memoryBackend,
  openDatabase,
  TICKET_SPENT_KEY,
  type DatabaseBackend,
} from "@obsidion/front-core/headless"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { encodePaylinkInline } from "@obsidion/sdk"
import {
  rememberTicketSpent,
  ticketKnownSpent,
} from "@obsidion/wallet-features/flows/paylink/ticketSpent"
import { describe, expect, it } from "vitest"
import { ticketKeys } from "../src/platform/ticketKeys"

const RP = "zk.money"
const LINK = "link-1"
const ACCOUNT = { credentialId: "cred-1", l2Address: `0x${"ab".repeat(32)}` }

/** A page over `backend`, as each launch opens one, with its keys loaded. */
async function page(backend: DatabaseBackend) {
  const database = openDatabase(backend)
  const keys = ticketKeys(database)
  await keys.load()
  return { database, device: keys }
}

describe("ticketKeys", () => {
  it("knows nothing until it loads", () => {
    const keys = ticketKeys(openDatabase(memoryBackend()))
    expect(keys.get().loaded).toBe(false)
    expect(() => loadTicketSignupAccount({ device: keys }, RP, LINK)).toThrow()
  })

  it("keeps a ticket signup's binding for the next launch", async () => {
    const backend = memoryBackend()
    const first = await page(backend)
    const { attemptId } = await beginTicketSignupAccount(first, RP, LINK, "brave-otter-42")
    await completeTicketSignupAccount(first, RP, LINK, attemptId, ACCOUNT)
    expect(loadTicketSignupAccount(first, RP, LINK)).toEqual({ ...ACCOUNT, tag: "brave-otter-42" })

    const next = await page(backend)
    expect(loadTicketSignupAccount(next, RP, LINK)).toEqual({ ...ACCOUNT, tag: "brave-otter-42" })
  })

  it("keeps an attempt a kill left mid-ceremony, which no launch takes for a fresh signup", async () => {
    const backend = memoryBackend()
    await beginTicketSignupAccount(await page(backend), RP, LINK, "brave-otter-42")
    const next = await page(backend)
    expect(() => loadTicketSignupAccount(next, RP, LINK)).toThrow(/passkeyUnfinished/)
  })

  it("keeps the links whose ticket was refused as spent", async () => {
    const backend = memoryBackend()
    const fragment = encodePaylinkInline({
      secret: new Fr(1n),
      paylinkType: "paylinkDirect",
      classId: new Fr(2n),
      chainId: 31337,
      fallbackKeyHash: new Fr(3n),
      rollupVersion: 1,
      escrowTagSecret: Grumpkin.generator,
    })
    const first = await page(backend)
    await rememberTicketSpent(first, fragment)
    const saved = first.device.get().ticketSpent
    expect(await first.database.get(TICKET_SPENT_KEY)).toBe(saved)
    expect(ticketKnownSpent(first.device.get(), fragment)).toBe(true)

    const next = await page(backend)
    expect(ticketKnownSpent(next.device.get(), fragment)).toBe(true)
  })
})
