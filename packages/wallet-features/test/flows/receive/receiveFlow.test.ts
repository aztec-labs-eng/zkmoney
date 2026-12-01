/**
 * Receive's screen flow: the form it mints onto the visit's code once it settles, the reset a code
 * from elsewhere brings, and the receipt a payment shows while the Task mints the next code.
 */
import { expect, it, vi } from "vitest"
import {
  createRequests,
  createSipaDeposits,
  createTransfers,
  liveStore,
  memoryBackend,
  memoryStore,
  openDatabase,
  WalletError,
  type IdentityView,
  type SipaDepositFields,
} from "@obsidion/front-core/headless"
import {
  openReceiveFlow,
  type ReceiveDemo,
  type RequestContact,
} from "../../../src/flows/receive/receiveFlow"
import { addr, harness } from "../../receive/codeHarness"
import { NOW, at, receiveClock, receiveWork } from "./receiveWork"

receiveClock()

const river: IdentityView = {
  loaded: true,
  failed: false,
  value: { handle: "river", address: "0xriver", claimedAt: NOW },
}

/** The flow over the Task's work and a session's memory stores, started as Receive shows. */
function receiveScreen(
  work: ReturnType<typeof receiveWork>,
  demo?: ReceiveDemo,
  identity = memoryStore(river),
  request: RequestContact = async () => {},
) {
  const db = openDatabase(memoryBackend())
  const now = () => Date.now()
  /** The rail watches an address on its fast cadence while this is true. */
  const railWatched = memoryStore(false)
  const session = {
    receiveCode: work.work,
    transfers: createTransfers({ db, now }),
    sipaDeposits: createSipaDeposits({ db, account: true, now }),
    requests: createRequests({
      db,
      payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
    }),
    wake: work.wake,
    identity: identity.readonly,
    sipaPipeline: {
      observedAt: liveStore<number | undefined>(undefined, {
        whileSubscribed() {
          railWatched.set(true)
          return () => railWatched.set(false)
        },
      }),
    },
  }
  let requestsOpened = 0
  const flow = openReceiveFlow({ session, demo, request }, () => ({
    contacts: [],
    openRequests: () => void requestsOpened++,
  }))
  const leave = new AbortController()
  flow.start(leave.signal)
  work.end(() => leave.abort())
  return {
    flow,
    session,
    railWatched,
    leave: () => leave.abort(),
    shown: () => flow.state.get(),
    requestsOpened: () => requestsOpened,
  }
}

/** A request for 5 from alice, as Receive's contact picker sends it. */
const ALICE_REQUEST = { tag: "alice", requesterTag: "river", amountDisplay: "5" }

it("mints the settled form onto the code once, and a code from elsewhere resets the form", async () => {
  const work = receiveWork([at(1)])
  const { flow, shown } = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  expect(shown().code).toMatchObject({ amount: 0, address: addr(1) })
  flow.setAmount("5")
  flow.setNote("Lunch")
  await vi.advanceTimersByTimeAsync(799)
  expect(work.minted).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(shown()).toMatchObject({ amount: "5", note: "Lunch", code: { amount: 5, note: "Lunch" } })
  expect(work.minted).toHaveLength(2)
  await flow.requestContact(ALICE_REQUEST)
  expect(shown()).toMatchObject({ amount: "", note: "", code: { amount: 0, address: addr(1) } })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(work.minted).toHaveLength(3)
})

it("stops a contact request that still waits when the screen goes, and keeps the code's amount", async () => {
  const work = receiveWork([at(1)])
  const waiting: RequestContact = (_, signal) =>
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new WalletError("aborted", "screen gone"))),
    )
  const { flow, shown, leave } = receiveScreen(work, undefined, undefined, waiting)
  await vi.advanceTimersByTimeAsync(0)
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)
  expect(shown().code).toMatchObject({ amount: 5 })

  const requested = flow.requestContact(ALICE_REQUEST)
  leave()

  await expect(requested).rejects.toMatchObject({ code: "aborted" })
  expect(shown().code).toMatchObject({ amount: 5 })
})

it("leaves for Requests once a contact request goes while Receive shows", async () => {
  const work = receiveWork([at(1)])
  const { flow, requestsOpened } = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)

  await flow.requestContact(ALICE_REQUEST)

  expect(requestsOpened()).toBe(1)
})

it("stays where the person went when a contact request goes after Receive closes", async () => {
  const work = receiveWork([at(1)])
  let went!: () => void
  const going: RequestContact = () => new Promise<void>((resolve) => (went = resolve))
  const { flow, leave, requestsOpened } = receiveScreen(work, undefined, undefined, going)
  await vi.advanceTimersByTimeAsync(0)
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)

  const requested = flow.requestContact(ALICE_REQUEST)
  leave()
  went()
  await requested

  expect(requestsOpened()).toBe(0)
})

it("marks a form the code didn't take, until a later form is minted", async () => {
  const work = receiveWork([at(2)])
  const { flow, shown } = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  const mint = work.deps.mint
  work.deps.mint = () => {
    work.deps.mint = mint
    return Promise.reject(new Error("node down"))
  }
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)
  expect(shown()).toMatchObject({ failed: true, code: { amount: 0 } })
  flow.setAmount("6")
  await vi.advanceTimersByTimeAsync(800)
  expect(shown()).toMatchObject({ failed: false, amount: "6", code: { amount: 6 } })
})

it("mints a form the code didn't take again at once when it is typed back to", async () => {
  const work = receiveWork([at(6)])
  const { flow, shown } = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  const mint = work.deps.mint
  work.deps.mint = () => {
    work.deps.mint = mint
    return Promise.reject(new Error("node down"))
  }
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)
  expect(shown()).toMatchObject({ failed: true, code: { amount: 0 } })
  flow.setAmount("50")
  await vi.advanceTimersByTimeAsync(100)
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(0)
  expect(shown()).toMatchObject({ failed: false, code: { amount: 5 } })
  await vi.advanceTimersByTimeAsync(800)
  expect(work.minted).toHaveLength(2)
})

it("mints the settled form once the token's service is rebuilt, rather than marking it not taken", async () => {
  const work = receiveWork([at(7)])
  const { flow, shown } = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  work.rebuild()
  flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)
  expect(shown()).toMatchObject({ failed: false, code: { amount: 0 } })
  work.build()
  await vi.advanceTimersByTimeAsync(0)
  expect(shown()).toMatchObject({ failed: false, code: { amount: 5 } })
})

it("never mints a form still waiting for its turn when the screen goes", async () => {
  const work = receiveWork([null, at(8)])
  const screen = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  const mint = work.deps.mint
  let open = () => {}
  const gate = new Promise<void>((resolve) => (open = resolve))
  work.deps.mint = async (args) => {
    await gate
    return mint(args)
  }
  await vi.advanceTimersByTimeAsync(10_000)
  screen.flow.setAmount("5")
  await vi.advanceTimersByTimeAsync(800)
  screen.leave()
  open()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(work.minted.map((m) => m.amountInput)).toEqual(["", ""])
})

it("shows a deposit's receipt with the next code at once, and watches only a code on show", async () => {
  const work = receiveWork([at(3), at(4)])
  const screen = receiveScreen(work)
  await vi.advanceTimersByTimeAsync(0)
  const paid = screen.shown().code!
  expect(screen.railWatched.get()).toBe(true)
  work.paidIds.add(paid.requestId)
  await screen.session.sipaDeposits.adopt({
    sipaAddress: addr(3),
    recipientL2Address: "0xriver",
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: "0x03",
    l1ChainId: 1,
    networkId: "0xnet",
    amount: "12.5",
    tokenSymbol: "USDC",
    phase: "broadcast",
    startTime: NOW,
  } as SipaDepositFields)
  await vi.advanceTimersByTimeAsync(0)
  expect(screen.shown().payment).toEqual({ via: "ethereum", amount: 12.5, hadAddress: true })
  expect(screen.shown().code).toMatchObject({ amount: 0, address: addr(4) })
  expect(screen.railWatched.get()).toBe(false)
  screen.flow.showCode()
  expect(screen.shown().payment).toBeUndefined()
  expect(screen.railWatched.get()).toBe(true)
  screen.leave()
  expect(screen.railWatched.get()).toBe(false)
  expect(work.visits.shown.get()).toBe(false)
})

it("opens the dev demo's stand-in code and its payment once the name loads, with the wallet's services never ready", async () => {
  const work = receiveWork([], { built: false })
  const standIn = harness([at(5)])
  const identity = memoryStore<IdentityView>({ loaded: false, failed: false, value: null })
  const tags: string[] = []
  const { shown } = receiveScreen(
    work,
    async (tag) => {
      tags.push(tag)
      return {
        deps: standIn.deps,
        payment: { via: "private", amount: 12.5, payer: "@bob", hadAddress: true },
      }
    },
    identity,
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(shown().code).toBeUndefined()
  identity.set(river)
  await vi.advanceTimersByTimeAsync(0)
  expect(tags).toEqual(["river"])
  expect(shown()).toMatchObject({
    payment: { via: "private", payer: "@bob" },
    code: { amount: 0, address: addr(5) },
  })
  expect(work.minted).toHaveLength(0)
})
