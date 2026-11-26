// Payments over an account, a token and an Operations store that exist only in this file.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  createOperations,
  decodeRequestInline,
  memoryBackend,
  memoryStore,
  openDatabase,
  type OperationEvent,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { afterEach, describe, expect, it, vi } from "vitest"
import { FEE_READ_MS, openPayments, type PaymentsDeps } from "../src/app/payments"
import { feeCap } from "./support/feeCap"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const SENT = `0x${"0f".repeat(32)}`
const NOW = 1_800_000_000_000
const DAY = 86_400

const resolved = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"5e".repeat(20)}`,
  l2Address,
  rollupId: "7",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"6f".repeat(20)}`,
})

function payments(over: Partial<PaymentsDeps> = {}) {
  const operations = createOperations({ db: openDatabase(memoryBackend()), now: () => NOW })
  const deps: PaymentsDeps = {
    account: { getAddress: () => SENDER },
    token: {
      fetchTokenInformation: () =>
        Promise.resolve({ address: TOKEN.toString(), name: "Dai", symbol: "DAI", decimals: 6 }),
    },
    // These cases run no flow, so the Session holds only its operations.
    session: { operations } as unknown as PaymentsDeps["session"],
    prepare: () => Promise.resolve(),
    feesTooHigh: feeCap(false),
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    tag: "ada",
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    now: () => NOW,
    ...over,
  }
  return { made: openPayments(deps), operations, deps }
}

describe("finding a name", () => {
  const stale = () => Promise.resolve({ status: "staleRollup" } as const)

  it.each([
    {
      name: "a registered name, as typed",
      tag: " @Bob ",
      over: {},
      found: { tag: "bob", payable: true, address: BOB },
    },
    {
      name: "a name nobody registered",
      tag: "carol",
      over: {},
      found: { tag: "carol", payable: false },
    },
    {
      name: "a name whose account has not upgraded",
      tag: "bob",
      over: { resolveTag: stale },
      found: { tag: "bob", payable: false, notUpgraded: true },
    },
  ])("says whether $name can be paid, and which account it names", async ({ tag, over, found }) => {
    expect(await payments(over).made.findTag({ tag })).toEqual(found)
  })

  it("refuses text that is no name", async () => {
    await expect(payments().made.findTag({ tag: "  " })).rejects.toMatchObject({
      code: "name.invalid",
    })
  })
})

describe("a payment's reply", () => {
  const EARLIER = `0x${"0e".repeat(32)}`

  it("carries this page's Operation's hash, not one an earlier page left sent, and gives up on the Page's clock", async () => {
    const { deps, operations } = payments()
    await operations.begin({ operationId: "earlier", flow: "send", summary: "$1 to @bob" })
    await operations.apply("earlier", { type: "sent", txHash: EARLIER })
    operations.release("earlier")
    const wallClock = memoryStore(NOW)
    const page = {
      platform: { passkey: { isCancelled: () => false } },
      now: () => NOW,
      wallClock: wallClock.readonly,
    }
    // The proof never runs: the test stands in for the flow once its Operation begins.
    const session = {
      operations,
      page: { ...page, prover: { runUserFlow: () => new Promise(() => {}) } },
    }
    const replied = openPayments({
      ...deps,
      session: session as unknown as PaymentsDeps["session"],
    }).send({ amount: "1", tag: "bob" })
    await vi.waitFor(() => expect(operations.live.get().size).toBe(1))
    const [mine] = operations.live.get()
    await operations.apply(mine!, { type: "sent", txHash: SENT })
    const { txHash, included } = await replied
    expect(txHash).toBe(SENT)
    wallClock.set(NOW + 5 * 60_000 - 1)
    expect(await Promise.race([included, Promise.resolve("waiting")])).toBe("waiting")
    wallClock.set(NOW + 5 * 60_000)
    expect(await included).toBe("unknown")
  })
})

afterEach(() => vi.useRealTimers())

describe("a payment while network fees are high", () => {
  it.each(["send", "createPaylink"] as const)(
    "refuses a %s before its passkey while fees are above the ClaimFPC's cap",
    async (kind) => {
      const prepare = vi.fn(() => Promise.resolve())
      const { made, operations } = payments({ feesTooHigh: feeCap(true), prepare })
      const paid =
        kind === "send"
          ? made.send({ amount: "1", tag: "bob" })
          : made.createPaylink({ amount: "1" })
      await expect(paid).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
      expect(prepare).not.toHaveBeenCalled()
      expect(operations.live.get().size).toBe(0)
    },
  )

  it("reads the fees again rather than trusting the last minute's read", async () => {
    const fees = feeCap(false, true)
    expect(await fees.read()).toBe(false)
    const { made } = payments({ feesTooHigh: fees })
    await expect(made.send({ amount: "1", tag: "bob" })).rejects.toMatchObject({
      code: "sponsorship.feesTooHigh",
    })
  })

  it("leaves a payment to the node when the fee read does not answer", async () => {
    vi.useFakeTimers()
    const { made } = payments({
      feesTooHigh: feeCap("unanswered"),
      prepare: () => Promise.reject(new Error("prepared")),
    })
    const paid = expect(made.send({ amount: "1", tag: "bob" })).rejects.toThrow("prepared")
    await vi.advanceTimersByTimeAsync(FEE_READ_MS)
    await paid
  })

  it("leaves a payment to the node when the fee read fails", async () => {
    const { made } = payments({
      feesTooHigh: feeCap(new Error("node unreachable")),
      prepare: () => Promise.reject(new Error("prepared")),
    })
    await expect(made.send({ amount: "1", tag: "bob" })).rejects.toThrow("prepared")
  })
})

describe("how a payment ended", () => {
  it.each([
    { ending: "mined", event: { type: "settled", at: NOW } },
    { ending: "failed", event: { type: "failed", at: NOW, cause: "dropped" } },
  ] as { ending: string; event: OperationEvent }[])(
    "says $ending once the Operation that sent it ends so",
    async ({ ending, event }) => {
      const { made, operations } = payments()
      await operations.begin({ operationId: "op", flow: "send", summary: "$1 to @bob" })
      await operations.apply("op", { type: "sent", txHash: SENT })
      const watched = made.watch(SENT)
      await operations.apply("op", event)
      expect(await watched).toBe(ending)
    },
  )
})

describe("a request link", () => {
  const packet = (url: string) => decodeRequestInline(url.slice(url.indexOf("#") + 1))

  it("asks for the amount to the account's name, for seven days", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "2.5", note: "rent" })
    expect(url.startsWith(`${ORIGIN}/pay/ada#`)).toBe(true)
    const asked = packet(url)
    expect(asked).toMatchObject({
      requesterTag: "ada",
      amountAtomic: 2_500_000n,
      tokenDecimals: 6,
      note: "rent",
    })
    // A payer checks the name still belongs to the account that asked.
    const pin = asked.requesterAddress ?? asked.requesterPin
    expect(SENDER.toString().startsWith(pin!.toLowerCase())).toBe(true)
    expect(asked.expiresAt).toBeGreaterThan(NOW + 6 * DAY * 1000)
  })

  it("asks for any amount when it names none", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "" })
    expect(packet(url).amountAtomic).toBe(0n)
  })
})
