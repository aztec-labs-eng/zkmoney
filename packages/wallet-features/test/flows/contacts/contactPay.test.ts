/**
 * A request to a contact over in-memory fakes: the account's services are ready from the start, the
 * contact lookup answers when the test says, the client keeps every peer it sends to, and the
 * requests Store is the real one over memory.
 */
import { describe, expect, it } from "vitest"
import {
  createRequests,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
} from "@obsidion/front-core/headless"
import { requestFromContact, type ContactSession } from "../../../src/flows/contacts/contactPay"

const NOW = 1_700_000_000_000
const ALICE_XMTP = `0x${"44".repeat(20)}`
const TOKEN = `0x${"33".repeat(32)}`

const asked = { tag: "alice", requesterTag: "bob", amountDisplay: "12.5", note: "Dinner" }

/** A signed-in session whose contact lookup waits until `found`. */
function world() {
  let lookingUp!: () => void
  const lookup = new Promise<void>((resolve) => (lookingUp = resolve))
  let found!: () => void
  const answer = new Promise<{ status: "resolved"; xmtpAddress: string }>(
    (resolve) => (found = () => resolve({ status: "resolved", xmtpAddress: ALICE_XMTP })),
  )
  const sent: string[] = []
  const requests = createRequests({
    milestones: { reached: () => true },
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })
  const session = {
    wallet: fixed("wallet", { networkId: "aztec-dev" }),
    contractService: fixed("contractService", {}),
    account: fixed("account", {}),
    token: fixed("token", {
      fetchTokenInformation: async () => ({ address: TOKEN, symbol: "USDC", decimals: 6 }),
    }),
    xmtpClient: fixed("xmtpClient", {
      canMessage: async (addresses: string[]) =>
        Object.fromEntries(addresses.map((address) => [address, true])),
      async sendRequest(peer: string) {
        sent.push(peer)
        return "sent-1"
      },
    }),
    page: {
      chain: {
        resolveTag: () => {
          lookingUp()
          return answer
        },
      },
      now: () => NOW,
    },
    requests,
  } as unknown as ContactSession
  return { session, sent, requests, lookup, found }
}

describe("requestFromContact", () => {
  it("sends the request once the contact lookup answers, and keeps its row", async () => {
    const w = world()
    const done = requestFromContact(w.session, asked, new AbortController().signal)
    await w.lookup
    w.found()
    await done

    expect(w.sent).toEqual([ALICE_XMTP])
    expect(await w.requests.all()).toMatchObject([
      { contactTag: "alice", direction: "outgoing", status: "pending", note: "Dinner" },
    ])
  })

  it("sends nothing and keeps no row when the screen goes during the contact lookup", async () => {
    const w = world()
    const screen = new AbortController()
    const done = requestFromContact(w.session, asked, screen.signal)
    await w.lookup
    screen.abort()
    w.found()

    await expect(done).rejects.toMatchObject({ code: "aborted" })
    expect(w.sent).toEqual([])
    expect(await w.requests.all()).toEqual([])
  })
})
