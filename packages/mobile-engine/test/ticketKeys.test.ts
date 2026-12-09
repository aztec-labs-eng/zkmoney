// The phone's paylink ticket keys outlive the page that saved them, as the web's do.
import {
  beginTicketSignupAccount,
  completeTicketSignupAccount,
  loadTicketSignupAccount,
  loadTicketSignupAttempt,
  memoryBackend,
  openDatabase,
  restartTicketSignupAccount,
  TICKET_SPENT_KEY,
  type DatabaseBackend,
  type TicketSignupCreating,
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
    expect(() => loadTicketSignupAccount({ device: keys }, RP, LINK)).toThrow(
      expect.objectContaining({ code: "wallet.notReady" }),
    )
  })

  it("keeps a commit that lands while its load is out", async () => {
    const backend = memoryBackend()
    let read!: () => void
    const reading = new Promise<void>((resolve) => (read = resolve))
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const slow: DatabaseBackend = {
      ...backend,
      range: async (...args) => {
        const entries = await backend.range(...args)
        read()
        await released
        return entries
      },
    }
    const database = openDatabase(slow)
    const own = { database, device: ticketKeys(database) }

    const loading = own.device.load()
    await reading
    const committing = beginTicketSignupAccount(own, RP, LINK, "brave-otter-42")
    // Every pending step but the held read runs, so a commit the load does not hold back lands now.
    await new Promise((resolve) => setTimeout(resolve))
    release()
    await Promise.all([loading, committing])

    expect(loadTicketSignupAttempt(own, RP, LINK)).toMatchObject({ tag: "brave-otter-42" })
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

  it("keeps an attempt a kill left mid-ceremony until it restarts, then forgets it for good", async () => {
    const backend = memoryBackend()
    await beginTicketSignupAccount(await page(backend), RP, LINK, "brave-otter-42")
    const next = await page(backend)
    expect(() => loadTicketSignupAccount(next, RP, LINK)).toThrow(
      expect.objectContaining({ code: "onboarding.passkeyUnfinished" }),
    )

    const { attemptId } = loadTicketSignupAttempt(next, RP, LINK) as TicketSignupCreating
    await restartTicketSignupAccount(next, RP, LINK, attemptId)
    expect(loadTicketSignupAttempt(next, RP, LINK)).toBeNull()
    expect(loadTicketSignupAttempt(await page(backend), RP, LINK)).toBeNull()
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
