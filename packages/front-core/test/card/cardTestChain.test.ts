/** The test-environment L2: each chain step is a dev route, and a fake fetch records them. */
import { describe, expect, it } from "vitest"
import {
  CardClient,
  CardSimError,
  CardTestModeError,
  createCardSim,
  createSimPost,
  createTestChain,
  fetchDevProgram,
  unitsPerCentOf,
  type VaultHandle,
} from "../../src/card"

const CARD_API = "https://card-api.test"
const SIM = "https://card-sim.test"
const VAULT = `0x${"b".repeat(64)}`
const ACCOUNT = `0x${"a".repeat(64)}`
const UNITS = unitsPerCentOf(18)

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown }

function fakeStack(
  answers: Record<string, { status?: number; body: unknown } | undefined> = {},
) {
  const calls: Call[] = []
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    const method = init?.method ?? "GET"
    calls.push({
      method,
      url: `${u.origin}${u.pathname}`,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    })
    const answer = answers[`${method} ${u.pathname}`]
    if (!answer) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 })
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
  }) as unknown as typeof fetch
  return { calls, fetch: fetchFake }
}

const vault: VaultHandle = {
  index: 0,
  address: VAULT,
  account: ACCOUNT,
  registration: () => ({ vault: VAULT }),
  sign: async () => "sig",
  cardSalt: () => "0x01",
  commitment: async () => "0x02",
}

const view = (over: Record<string, string> = {}) => ({
  vault: VAULT,
  tokens: "5000",
  credit: "0",
  backing: "0",
  reserve: "0",
  spendable: "5000",
  withdrawable: "5000",
  shortfall: "0",
  ...over,
})

function chainOf(stack: ReturnType<typeof fakeStack>, opts: { token?: string } = { token: "secret" }) {
  return createTestChain({
    vaultAt: async () => vault,
    unitsPerCent: UNITS,
    cardApiUrl: CARD_API,
    post: createSimPost({ simUrl: SIM, token: () => opts.token, fetch: stack.fetch }),
    program: { perTxnCap: 1000n, perDayCap: 5000n, exitDelay: 1200n },
    now: () => 1_000,
    fetch: stack.fetch,
  })
}

describe("the test-environment chain", () => {
  it("sends the sim token and the cents of each deposit, card and exit call", async () => {
    const stack = fakeStack({
      [`POST /dev/vault/${VAULT}/deposit`]: { body: {} },
      [`POST /dev/vault/${VAULT}/card`]: { body: {} },
      [`POST /dev/vault/${VAULT}/exit`]: { body: {} },
    })
    const chain = chainOf(stack)
    await chain.fund(vault, 2500n * UNITS)
    await chain.setCard(vault, "0xabc")
    await chain.requestExit(vault, 700n * UNITS)
    expect(stack.calls.map((c) => [c.url, c.body])).toEqual([
      [`${SIM}/dev/vault/${VAULT}/deposit`, { cents: "2500" }],
      [`${SIM}/dev/vault/${VAULT}/card`, { commitment: "0xabc" }],
      [`${SIM}/dev/vault/${VAULT}/exit`, { cents: "700" }],
    ])
    expect(stack.calls.every((c) => c.headers["x-sim-token"] === "secret")).toBe(true)
  })

  it("sends the co-signed total of a withdrawal to /withdraw", async () => {
    const stack = fakeStack({ [`POST /dev/vault/${VAULT}/withdraw`]: { body: {} } })
    const chunk = (cents: bigint) => ({
      amountUnits: cents * UNITS,
      nonce: "0x1",
      expiry: 0n,
      signature: [],
    })
    await chainOf(stack).withdraw(vault, [chunk(300n), chunk(450n)])
    expect(stack.calls[0]?.body).toEqual({ cents: "750" })
  })

  it("opens an independent withdrawal after the exit delay and pays it out with /withdraw", async () => {
    const stack = fakeStack({
      [`POST /dev/vault/${VAULT}/exit`]: { body: {} },
      [`POST /dev/vault/${VAULT}/withdraw`]: { body: {} },
      "GET /v1/me": { body: { application: null, cards: [], vault: {}, view: view() } },
    })
    const chain = chainOf(stack)
    await chain.requestExit(vault, 100n * UNITS)
    const open = await chain.readState(vault)
    expect([open.exitUnits, open.exitApplyAt]).toEqual([100n * UNITS, 2_200n])
    await chain.exit(vault, [60n * UNITS, 40n * UNITS])
    expect(stack.calls.at(-1)?.body).toEqual({ cents: "100" })
    expect((await chain.readState(vault)).exitApplyAt).toBe(0n)
  })

  it("reads the balance from the Card System and the caps from the program", async () => {
    const stack = fakeStack({
      "GET /v1/me": {
        body: { application: null, cards: [], vault: {}, view: view({ tokens: "42" }) },
      },
    })
    const s = await chainOf(stack).readState(vault)
    expect(s.tokensUnits).toBe(42n * UNITS)
    expect([s.perTxnUnits, s.perDayUnits, s.controller]).toEqual([1000n, 5000n, ACCOUNT])
    const me = stack.calls[0]
    expect(me?.url).toBe(`${CARD_API}/v1/me`)
    expect(me?.headers["x-vault"]).toBe(VAULT)
  })

  it("counts a Vault as deployed once the Card System knows it", async () => {
    const known = fakeStack({
      "GET /v1/me": { body: { application: null, cards: [], vault: {}, view: view() } },
    })
    expect(await chainOf(known).isDeployed(vault)).toBe(true)
    expect(await chainOf(fakeStack()).isDeployed(vault)).toBe(false)
  })

  it("does not deploy or register the Vault locally", async () => {
    const stack = fakeStack()
    const chain = chainOf(stack)
    await chain.deploy(vault)
    await chain.registerLocally(vault)
    expect(stack.calls).toEqual([])
  })

  it("refuses an action that has no dev route", () => {
    const chain = chainOf(fakeStack())
    expect(() => chain.requestCaps(vault, 1n, 1n)).toThrow(CardTestModeError)
    expect(() => chain.cancelExit(vault)).toThrow(CardTestModeError)
    expect(() => chain.recover(vault, ACCOUNT)).toThrow(CardTestModeError)
  })

  it("refuses a dev route call without a sim token, before it sends anything", async () => {
    const stack = fakeStack()
    await expect(chainOf(stack, {}).fund(vault, UNITS)).rejects.toMatchObject({
      reason: "no_sim_token",
    })
    expect(stack.calls).toEqual([])
  })

  it("runs through the client: set up registers with the Card System and does not deploy", async () => {
    const stack = fakeStack({ "POST /v1/vaults": { body: { vault: VAULT, status: "ok" } } })
    const client = new CardClient({
      chain: chainOf(stack),
      cardApiUrl: CARD_API,
      account: ACCOUNT,
      now: () => 1_000,
      fetch: stack.fetch,
    })
    await client.setUp()
    const paths = stack.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)
    // find() asks about each of the four Vault indices before setUp registers the first.
    expect(paths).toEqual([...Array<string>(4).fill("GET /v1/me"), "POST /v1/vaults"])
  })
})

describe("the sim client", () => {
  it("reads the program values and defaults the decimals to 18", async () => {
    const stack = fakeStack({
      "GET /dev/program": {
        body: {
          token: "0x1",
          settlementAccount: "0x2",
          registry: "0x3",
          rateCapUnits: "1000",
          userChangeDelay: "600",
          exitDelay: "1200",
          defaultPerTxnUnits: "10",
          defaultPerDayUnits: "20",
          maxNoteCents: "258300",
          identityProof: { devProof: "c4-dev" },
        },
      },
    })
    const program = await fetchDevProgram(`${SIM}/`, stack.fetch)
    expect(program).toMatchObject({
      rateCap: "1000",
      perTxnCap: "10",
      perDayCap: "20",
      exitDelay: 1200,
      userChangeDelay: 600,
      decimals: 18,
      maxNoteCents: 258300n,
    })
    expect(stack.calls[0]?.headers["x-sim-token"]).toBeUndefined()
  })

  it("refuses a program with a missing value", async () => {
    const stack = fakeStack({ "GET /dev/program": { body: { token: "0x1" } } })
    await expect(fetchDevProgram(SIM, stack.fetch)).rejects.toBeInstanceOf(CardSimError)
  })

  it("sends authorize, settle and refund with the token", async () => {
    const stack = fakeStack({
      "POST /sim/authorize": { body: { txnId: "t1", approved: true } },
      "POST /sim/settle": { body: { txnId: "t1" } },
      "POST /sim/refund": { body: { txnId: "t2" } },
    })
    const sim = createCardSim({ simUrl: SIM, fetch: stack.fetch })
    await expect(sim.authorize({ cardId: "c1", cents: 1250n, mcc: "5411" })).rejects.toMatchObject({
      reason: "no_sim_token",
    })
    sim.setToken("  tok ")
    expect(await sim.authorize({ cardId: "c1", cents: 1250n, mcc: "5411" })).toEqual({
      txnId: "t1",
      approved: true,
      reason: undefined,
    })
    await sim.settle("t1")
    await sim.refund({ cardId: "c1", cents: 1250n })
    expect(stack.calls.map((c) => [c.url, c.body, c.headers["x-sim-token"]])).toEqual([
      [`${SIM}/sim/authorize`, { cardId: "c1", amount: 1250, mcc: "5411" }, "tok"],
      [`${SIM}/sim/settle`, { txnId: "t1" }, "tok"],
      [`${SIM}/sim/refund`, { cardId: "c1", amount: 1250 }, "tok"],
    ])
  })

  it("reports a refused request with the status", async () => {
    const stack = fakeStack({ "POST /sim/settle": { status: 401, body: { error: "unauthorized" } } })
    const sim = createCardSim({ simUrl: SIM, fetch: stack.fetch })
    sim.setToken("bad")
    await expect(sim.settle("t1")).rejects.toMatchObject({ status: 401, error: "unauthorized" })
  })
})
