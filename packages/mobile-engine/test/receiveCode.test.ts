// Receive's code as the app hears it: withheld until the name is active, kept until it is stale or
// paid, and shown paid until Show code.
import {
  createContacts,
  createReceiveCodes,
  createRequests,
  createSipaDeposits,
  createTransfers,
  memoryBackend,
  memoryStore,
  openDatabase,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core"
import type { Token } from "@obsidion/sdk"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mintCodeRequest } from "../src/app/payments"
import { activeName, openReceiveCode } from "../src/app/receiveCode"
import type { EngineRegistration } from "../src/protocol"
import { account, ADDRESS, holding, running, SIGN_IN } from "./harness"

const NOW = 1_700_000_000_000
const DAY = 86_400_000
const ORIGIN = "https://wallet.test"
/** Below the field's modulus, as a link encodes it. */
const TOKEN = `0x${"1c".repeat(32)}`
const BOB = `0x${"2e".repeat(32)}`
const PAID = `0x${"ab".repeat(32)}`
const DAI = { address: TOKEN, name: "DAI", symbol: "DAI", decimals: 6 } as Token
const PLAIN = { atomic: "0", decimals: 6 }
/** A code minted about `days` from the test's start: the clock moves as the test waits. */
const expiring = (days: number) => expect.closeTo(NOW + days * DAY, -5)
const FIVE = { atomic: "5000000", decimals: 6 }

/** Bob's private transfer of 5 DAI that carries `requestId`. */
const paying = (requestId: string) =>
  ({
    id: PAID,
    action: "receive",
    status: "success",
    txHash: PAID,
    timestamp: NOW,
    from: "bob",
    senderL2Address: BOB,
    requestId,
    amountAtomic: 5_000_000n,
    token: { ...DAI, logo: "", amount: 5, price: 1 },
  } as TokenTransaction)

let open: ReturnType<typeof running> | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
})

/** A signed-in account whose code is minted over in-memory stores once `name` is set. */
async function signedIn() {
  const db = openDatabase(memoryBackend())
  const payments = memoryStore({
    rows: [] as Transaction[],
    deposits: [],
    loaded: true,
    failed: false,
  })
  const requests = createRequests({ db, payments: payments.readonly })
  const transfers = createTransfers({ db, now: Date.now })
  const contacts = createContacts({ db, now: Date.now })
  const name = memoryStore<string | undefined>(undefined)
  const code = openReceiveCode({
    codes: createReceiveCodes({ db, legacy: db }),
    requests,
    transfers,
    sipaDeposits: createSipaDeposits({ db, account: true, now: Date.now }),
    contacts,
    networkId: "net",
    address: ADDRESS,
    name: name.readonly,
    mint: (tag, form) =>
      mintCodeRequest(
        { token: { fetchTokenInformation: async () => DAI }, networkId: "net", linkOrigin: ORIGIN },
        tag,
        ADDRESS,
        form,
      ),
    now: Date.now,
  })
  const page = (open = running(holding(account({ receiveCode: code }))))
  await vi.advanceTimersByTimeAsync(0)
  await page.request("signIn", SIGN_IN)
  const activate = async () => {
    name.set("ada")
    await vi.waitFor(() => expect(shown()).toBeDefined())
  }
  const shown = () => page.states.at(-1)?.account?.receiveCode
  /** The statuses of the account's requests, sorted: codes minted in one ms keep no order. */
  const statuses = () =>
    requests.view
      .get()
      .map((r) => r.status)
      .sort()
  /** Bob pays the code's request. */
  const pay = async () => {
    const asked = requests.view.get().find((r) => r.status === "pending")!
    const receive = paying(asked.id)
    await transfers.record({ ...receive, networkId: "net" })
    payments.set({ rows: [receive], deposits: [], loaded: true, failed: false })
  }
  const ask = (method: string, params: unknown = null) =>
    page.request(method, JSON.stringify(params))
  return { activate, shown, statuses, pay, ask, contacts, requests }
}

describe("the receive code", () => {
  it("shows no code until the name is active, then one any amount pays for seven days", async () => {
    const { activate, shown, statuses } = await signedIn()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shown()).toBeUndefined()
    expect(statuses()).toEqual([])

    await activate()
    expect(shown()).toEqual({
      url: expect.stringMatching(/^https:\/\/wallet\.test\/pay\/ada#/),
      amount: PLAIN,
      expiresAt: expiring(7),
    })
    const url = shown()?.url
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shown()?.url).toBe(url)
    expect(statuses()).toEqual(["pending"])
  })

  it("mints a stale code anew, and takes the old one off the requests", async () => {
    const { activate, shown, statuses } = await signedIn()
    await activate()
    const url = shown()?.url
    vi.setSystemTime(NOW + 7 * DAY)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shown()).toMatchObject({ amount: PLAIN, expiresAt: expiring(14) })
    expect(shown()?.url).not.toBe(url)
    expect(statuses()).toEqual(["cancelled", "pending"])
  })

  it("puts an amount and note on the code, and clears them back to one plain code", async () => {
    const { activate, shown, statuses, ask } = await signedIn()
    await activate()
    expect(await ask("setReceiveCode", { amount: "5", note: "lunch" })).toEqual({
      ok: true,
      value: null,
    })
    expect(shown()).toMatchObject({ amount: FIVE, note: "lunch" })

    expect(await ask("clearReceiveCode")).toEqual({ ok: true, value: null })
    const plain = shown()
    expect(plain).toEqual({ url: expect.any(String), amount: PLAIN, expiresAt: expiring(7) })
    await ask("clearReceiveCode")
    expect(shown()).toEqual(plain)
    expect(statuses()).toEqual(["cancelled", "cancelled", "pending"])
  })

  it.each([
    [
      "a note past the cap",
      true,
      { amount: "1", note: "x".repeat(PAYMENT_REQUEST_NOTE_MAX_LEN + 1) },
      "invariant",
    ],
    ["a code before the name is active", false, { amount: "1" }, "contact.unavailable"],
  ])("refuses %s", async (_, active, form, code) => {
    const { activate, ask, statuses } = await signedIn()
    if (active) await activate()
    const before = statuses()
    expect(await ask("setReceiveCode", form)).toMatchObject({ ok: false, failure: { code } })
    expect(statuses()).toEqual(before)
  })

  it("shows a private payment and who paid it until Show code, then the next code", async () => {
    const { activate, shown, statuses, pay, ask, contacts } = await signedIn()
    await contacts.addEntry({ name: "Bob", tag: "bob", address: BOB, autoAdded: true })
    await activate()
    await ask("setReceiveCode", { amount: "5", note: "lunch" })
    const asked = shown()

    await pay()
    await vi.waitFor(() => expect(shown()?.paid).toBeDefined())
    expect(shown()).toEqual({
      ...asked,
      paid: { amount: FIVE, via: "private", payer: "Bob", added: false },
    })
    // The payer is approved after the payment shows.
    await contacts.approveAutoAdded(BOB)
    await vi.waitFor(() => expect(shown()?.paid?.added).toBe(true))
    await vi.waitFor(() => expect(statuses()).toEqual(["cancelled", "fulfilled", "pending"]))

    expect(await ask("showNextCode")).toEqual({ ok: true, value: null })
    expect(shown()).toEqual({ url: expect.any(String), amount: PLAIN, expiresAt: expiring(7) })
    expect(shown()?.url).not.toBe(asked?.url)
  })
})

describe("activeName", () => {
  const registration = (stage: EngineRegistration["stage"]) =>
    ({ tag: "ada", stage, paused: false, settled: false } as EngineRegistration)

  it.each<[string, boolean, EngineRegistration | undefined, string | undefined]>([
    ["while the registrations load", false, undefined, undefined],
    ["while the registration owes its deposit", true, registration("reserved"), undefined],
    ["once the deposit reached the address", true, registration("received"), "ada"],
    ["with no registration on the page", true, undefined, "ada"],
  ])("reads %s", (_, loaded, open, expected) => {
    const name = activeName(
      memoryStore<string | undefined>("ada").readonly,
      memoryStore({ loaded }).readonly,
      memoryStore(open).readonly,
    )
    expect(name.get()).toBe(expected)
  })
})
