/**
 * Asking a contact for funds and declining a request, over the real requests and Operations Stores
 * in memory. The contact lookup answers when the test says, and the send fails before its proof
 * because the session holds no secret to seal the posts with.
 */
import { describe, expect, it, vi } from "vitest"
import {
  createOperations,
  createRequests,
  fixed,
  loadRecords,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type StoredRequest,
} from "@obsidion/front-core/headless"
import { sessions } from "../../../../front-core/test/engine/taskTable"
import { requestFromContact, type ContactSession } from "../../../src/flows/contacts/contactPay"
import { declineRequestById, retryRequestById } from "../../../src/flows/contacts/requestActions"
import { requestDeclines, requestPostState } from "../../../src/flows/contacts/requestPosts"

const NOW = 1_700_000_000_000
const ALICE = `0x${"04".repeat(32)}`
const TOKEN = `0x${"03".repeat(32)}`

const asked = { tag: "alice", amountDisplay: "12.5", note: "Dinner" }

/** A signed-in session whose contact lookup waits until `found`. */
function world() {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  let lookingUp!: () => void
  const lookup = new Promise<void>((resolve) => (lookingUp = resolve))
  let found!: () => void
  const answer = new Promise<{ status: "resolved"; l2Address: string }>(
    (resolve) => (found = () => resolve({ status: "resolved", l2Address: ALICE })),
  )
  const db = openDatabase(memoryBackend())
  const operations = createOperations({ db, now: () => NOW })
  const requests = createRequests({
    milestones: { reached: () => true },
    db,
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })
  const session = {
    db,
    operations,
    requests,
    wallet: fixed("wallet", { networkId: "aztec-dev" }),
    contractService: fixed("contractService", {}),
    account: fixed("account", {}),
    token: fixed("token", {
      fetchTokenInformation: async () => ({ address: TOKEN, symbol: "USDC", decimals: 6 }),
    }),
    identity: memoryStore({ value: { handle: "bob" } }),
    auth: { getSecretKey: async () => undefined },
    page: {
      chain: {
        resolveTag: () => {
          lookingUp()
          return answer
        },
      },
      platform: { passkey: { isCancelled: () => false }, telemetry: { event: () => {} } },
      prover: { runUserFlow: (run: () => Promise<unknown>) => run() },
      now: () => NOW,
    },
  } as unknown as ContactSession
  const operationRecords = () => loadRecords(operations.view)
  /** Resolves once operation `id` failed. */
  const failed = (id: string) =>
    vi.waitFor(async () =>
      expect((await operationRecords()).find((o) => o.operationId === id)?.state).toBe("failed"),
    )
  return { session, requests, lookup, found, operationRecords, failed }
}

describe("requestFromContact", () => {
  it("keeps a request that failed to go out, to send again under the same id", async () => {
    const w = world()
    const done = requestFromContact(w.session, asked, new AbortController().signal)
    await w.lookup
    w.found()
    const { id } = await done

    const [row] = await w.requests.all()
    expect(row).toMatchObject({ id, contactTag: "alice", status: "pending", note: "Dinner" })
    await w.failed(row!.operationId!)
    expect(requestPostState(row!, await w.operationRecords())).toBe("failed")

    await retryRequestById(w.session, id)
    expect(await w.requests.all()).toHaveLength(1)
  })

  it("keeps a request cancelled while its retry looks up the contact, and sends nothing", async () => {
    const w = world()
    const done = requestFromContact(w.session, asked, new AbortController().signal)
    await w.lookup
    w.found()
    const { id } = await done
    await w.failed(`request_${id}`)

    const { chain } = w.session.page
    const resolve = chain.resolveTag
    chain.resolveTag = async (...args) => {
      await w.requests.cancel(id, NOW)
      return resolve(...args)
    }
    await expect(retryRequestById(w.session, id)).rejects.toThrow()
    expect((await w.requests.get(id))?.status).toBe("cancelled")
    expect((await w.operationRecords()).map((o) => o.state)).toEqual(["failed"])
  })

  it("asks nobody once its screen closes during the contact lookup", async () => {
    const w = world()
    const screen = new AbortController()
    const done = requestFromContact(w.session, asked, screen.signal)
    await w.lookup
    screen.abort()
    w.found()
    await expect(done).rejects.toMatchObject({ code: "aborted" })
    expect(await w.requests.all()).toEqual([])
  })

  it("keeps no row when the contact lookup finds no account", async () => {
    const w = world()
    w.session.page.chain.resolveTag = async () => ({ status: "notFound" })
    await expect(
      requestFromContact(w.session, asked, new AbortController().signal),
    ).rejects.toMatchObject({ code: "contact.unregistered" })
    expect(await w.requests.all()).toEqual([])
  })
})

const incoming: StoredRequest = {
  id: `0x${"0c".repeat(32)}`,
  contactTag: "alice",
  requesterAddress: ALICE,
  asset: "USDC",
  direction: "incoming",
  status: "pending",
  createdAt: 0,
  kind: "contact",
  amountAtomic: "1",
  tokenDecimals: 6,
  tokenAddress: TOKEN,
  networkId: "aztec-dev",
}

describe("declineRequestById", () => {
  it("leaves a request open when its decline never went out", async () => {
    const w = world()
    await w.requests.addIncoming([incoming])
    expect(await declineRequestById(w.session, incoming.id)).toBe(true)
    await w.failed(`request-decline_${incoming.id}`)
    expect((await w.requests.all())[0]?.status).toBe("pending")
  })

  it("closes a request only once its decline landed", async () => {
    const w = world()
    await w.requests.addIncoming([incoming])
    const operationId = `request-decline_${incoming.id}`
    const { operations } = w.session
    await operations.begin({ operationId, flow: "request-decline", summary: "" }, NOW)
    await operations.apply(operationId, { type: "sent", txHash: "0x01" })
    const h = sessions(startRuntime)
    h.tasks.push(requestDeclines(w.session))
    h.start()
    const status = async () => (await w.requests.all())[0]?.status
    expect(await status()).toBe("pending")
    await operations.apply(operationId, { type: "settled", at: NOW })
    await vi.waitFor(async () => expect(await status()).toBe("declined"))
    h.end()
  })
})

describe("requestPostState", () => {
  const row = { id: "r", direction: "outgoing", status: "pending", operationId: "op" } as const
  const inState = (state: "local" | "sent" | "failed") => [{ operationId: "op", state }]

  it("offers a retry only for a request that never reached the chain", () => {
    expect(requestPostState(row, inState("local"))).toBe("sending")
    expect(requestPostState(row, inState("sent"))).toBeUndefined()
    expect(requestPostState(row, [])).toBe("failed")
    expect(requestPostState({ ...row, payerAddress: ALICE }, inState("failed"))).toBeUndefined()
    expect(requestPostState({ ...row, status: "cancelled" }, inState("failed"))).toBeUndefined()
    expect(requestPostState({ ...row, operationId: undefined }, [])).toBeUndefined()
  })
})
