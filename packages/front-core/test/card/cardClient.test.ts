import { describe, expect, it } from "vitest"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"
import {
  CardApiError,
  CardClient,
  WithdrawalRefused,
  applicationHash,
  effectiveCaps,
  splitExit,
  unitsPerCentOf,
  type CardChain,
  type IdentityProofProvider,
  type VaultChainState,
  type VaultHandle,
  type WithdrawChunk,
} from "../../src/card"

const ZERO = `0x${"0".repeat(64)}`
const UNITS = 10_000n
const ACCOUNT = `0x${"a".repeat(64)}`

type Call = { method: string; path: string; headers: Record<string, string>; body: string }

/** A Card System that answers the routes the client uses, and records each request. */
function fakeCardSystem(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: Call[] = []
  const fetchFake = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    const key = `${init.method} ${path}`
    calls.push({
      method: init.method ?? "GET",
      path,
      headers: init.headers as Record<string, string>,
      body: (init.body as string | undefined) ?? "",
    })
    const answer = answers[key]
    if (!answer) return new Response(JSON.stringify({ error: "not found" }), { status: 404 })
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
  }) as unknown as typeof fetch
  return { calls, fetch: fetchFake }
}

function vaultHandle(index: number, version = 0): VaultHandle {
  return {
    index,
    address: `0x${(index + 1 + version * 16).toString(16).padStart(64, "0")}`,
    account: ACCOUNT,
    registration: () => ({ vault: `vault-${index}`, constructorArgs: ["0x1"] }),
    sign: async (method, path, body, time) => `sig(${method} ${path} ${body} ${time})`,
    cardSalt: (cardId) => `0xsalt-${cardId}`,
    commitment: async (cardId, salt) => `0xcommit(${cardId},${salt})`,
  }
}

function state(over: Partial<VaultChainState> = {}): VaultChainState {
  return {
    tokensUnits: 0n,
    creditUnits: 0n,
    controller: ACCOUNT,
    pendingController: ZERO,
    controllerApplyAt: 0n,
    card: ZERO,
    perTxnUnits: 500n * UNITS,
    perDayUnits: 1000n * UNITS,
    pendingPerTxnUnits: 0n,
    pendingPerDayUnits: 0n,
    capsApplyAt: 0n,
    exitUnits: 0n,
    exitApplyAt: 0n,
    ...over,
  }
}

function fakeChain(
  over: { deployedAt?: number[]; state?: VaultChainState; maxNote?: bigint; versions?: number; deployedOld?: number[] } = {},
) {
  const log: string[] = []
  const deployed = new Set([
    ...(over.deployedAt ?? []).map((i) => vaultHandle(i).address),
    ...(over.deployedOld ?? []).map((i) => vaultHandle(i, 1).address),
  ])
  let chainState = over.state ?? state()
  const chain: CardChain = {
    unitsPerCent: UNITS,
    chainNow: async () => BigInt(NOW),
    maxNoteUnits: async () => over.maxNote ?? 1000n * UNITS,
    versions: over.versions ?? 1,
    vaultAt: async (i, version = 0) => (log.push(`vaultAt ${i} ${version}`), vaultHandle(i, version)),
    isDeployed: async (v) => deployed.has(v.address),
    registerLocally: async (v) => void log.push(`registerLocally ${v.index}`),
    deploy: async (v) => {
      log.push(`deploy ${v.index}`)
      deployed.add(v.address)
    },
    readState: async () => chainState,
    fund: async (_v, units) => void log.push(`fund ${units}`),
    setCard: async (_v, commitment) => void log.push(`setCard ${commitment}`),
    requestCaps: async (_v, a, b) => void log.push(`requestCaps ${a} ${b}`),
    requestController: async (_v, to) => void log.push(`requestController ${to}`),
    requestExit: async (_v, units) => void log.push(`requestExit ${units}`),
    cancelExit: async () => void log.push("cancelExit"),
    exit: async (_v, amounts) => void log.push(`exit ${amounts.join(",")}`),
    withdraw: async (_v, chunks: WithdrawChunk[]) =>
      void log.push(`withdraw ${chunks.map((c) => `${c.amountUnits}:${c.nonce}`).join(",")}`),
    recover: async (_v, to) => void log.push(`recover ${to}`),
  }
  return {
    chain,
    log,
    set: (next: VaultChainState) => (chainState = next),
  }
}

const NOW = 1_700_000_000
function client(chain: CardChain, answers: Parameters<typeof fakeCardSystem>[0] = {}) {
  const system = fakeCardSystem(answers)
  const c = new CardClient({
    chain,
    cardApiUrl: "https://card.example/",
    account: ACCOUNT,
    fetch: system.fetch,
    now: () => NOW,
  })
  return { c, ...system }
}

describe("finding the Vault", () => {
  it("tries index 0 up and registers the first Vault it finds in the PXE", async () => {
    const { chain, log } = fakeChain({ deployedAt: [2] })
    const { c } = client(chain)
    const found = await c.find()
    expect(found?.index).toBe(2)
    expect(log).toEqual(["vaultAt 0 0", "vaultAt 1 0", "vaultAt 2 0", "registerLocally 2"])
  })

  it("finds none when no index holds a Vault", async () => {
    const { chain } = fakeChain()
    expect(await client(chain).c.find()).toBeUndefined()
  })
})

describe("setting up", () => {
  const registered = { "POST /v1/vaults": { body: { vault: "v", status: "registered" } } }

  it("deploys a new Vault, then registers it with the Card System", async () => {
    const { chain, log } = fakeChain()
    const { c, calls } = client(chain, registered)
    await c.setUp()
    expect(log.filter((l) => l.startsWith("deploy") || l.startsWith("registerLocally"))).toEqual([
      "registerLocally 0",
      "deploy 0",
    ])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1/vaults" })
    expect(JSON.parse(calls[0]!.body)).toEqual({ vault: "vault-0", constructorArgs: ["0x1"] })
  })

  it("registers an existing Vault again without deploying it", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, registered)
    await c.setUp()
    expect(log.some((l) => l.startsWith("deploy"))).toBe(false)
    expect(calls).toHaveLength(1)
  })
})

describe("signed requests", () => {
  it("sends the Vault, the time and a signature over the method, path, body and time", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, {
      "POST /v1/card/lock": { body: { cardId: "c1", locked: true } },
    })
    await c.find()
    await c.lock()
    const call = calls[0]!
    expect(call.headers["x-vault"]).toBe(c.vault?.address)
    expect(call.headers["x-time"]).toBe(String(NOW))
    expect(call.headers["x-signature"]).toBe(`sig(POST /v1/card/lock {} ${NOW})`)
  })

  it("does not double the slash of the base URL", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, { "GET /v1/me": { body: meBody() } })
    await c.find()
    await c.status()
    expect(calls[0]?.path).toBe("/v1/me")
  })

  it("throws the reason the Card System gives", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain, { "POST /v1/card/lock": { status: 404, body: { error: "no card" } } })
    await c.find()
    await expect(c.lock()).rejects.toMatchObject({ status: 404, error: "no card" })
    await expect(c.lock()).rejects.toBeInstanceOf(CardApiError)
  })
})

function meBody() {
  return {
    application: { status: "approved" },
    cards: [
      {
        card_id: "old",
        status: "cancelled",
        last4: "1111",
        user_locked: false,
        provider_locked: false,
        system_locked: false,
        issued_at: null,
        cancelled_at: "2026-01-01",
      },
      {
        card_id: "c1",
        status: "issued",
        last4: "4242",
        user_locked: true,
        provider_locked: false,
        system_locked: false,
        issued_at: "2026-01-02",
        cancelled_at: null,
      },
    ],
    vault: {},
    view: {
      vault: "v",
      tokens: "5000",
      credit: "300",
      backing: "1200",
      reserve: "100",
      spendable: "4000",
      withdrawable: "3700",
      shortfall: "0",
    },
  }
}

describe("status and history", () => {
  it("shows the live card, the application and each balance in cents", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain, { "GET /v1/me": { body: meBody() } })
    await c.find()
    const s = await c.status()
    expect(s.application).toBe("approved")
    expect(s.card).toMatchObject({ cardId: "c1", status: "issued", last4: "4242", userLocked: true })
    expect(s.balances).toEqual({
      availableCents: 4000n,
      withdrawableCents: 3700n,
      creditCents: 300n,
      pendingCents: 1200n,
      reservedCents: 100n,
      shortfallCents: 0n,
      tokensCents: 5000n,
    })
  })

  it("has no application and no card before the user applies", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const body = { ...meBody(), application: null, cards: [] }
    const { c } = client(chain, { "GET /v1/me": { body } })
    await c.find()
    const s = await c.status()
    expect(s.application).toBe("none")
    expect(s.card).toBeUndefined()
  })

  it("lists the transactions and the decline reasons", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const body = {
      transactions: [
        {
          txn_id: "t1",
          card_id: "c1",
          kind: "spend",
          status: "completed",
          authorized: "1000",
          cleared: "950",
          credited: null,
          auth_time: "2026-01-03",
          merchant: "Cafe",
          mcc: "5812",
        },
      ],
      declines: [{ txn_id: "t2", cents: "7000", reason: "insufficient_funds", decided_at: "2026-01-04" }],
    }
    const { c } = client(chain, { "GET /v1/transactions": { body } })
    await c.find()
    const h = await c.history()
    expect(h.transactions[0]).toMatchObject({ id: "t1", authorizedCents: 1000n, clearedCents: 950n, creditedCents: 0n })
    expect(h.declines).toEqual([{ id: "t2", cents: 7000n, reason: "insufficient_funds", at: "2026-01-04" }])
  })
})

describe("applying", () => {
  it("binds the identity proof to the application hash and posts it with the terms time", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, { "POST /v1/applications": { body: { status: "received" } } })
    await c.find()
    const seen: unknown[] = []
    const identity: IdentityProofProvider = {
      prove: async (input) => (seen.push(input), { proof: "p" }),
    }
    const state = await c.apply(identity, "2026-02-01T00:00:00.000Z")
    expect(state).toBe("received")
    const expected = bytesToHex(
      sha256(utf8ToBytes(`${ACCOUNT}:${c.vault?.address}:2026-02-01T00:00:00.000Z`)),
    )
    expect(applicationHash(ACCOUNT, c.vault!.address, "2026-02-01T00:00:00.000Z")).toBe(expected)
    expect(seen[0]).toMatchObject({ applicationHash: expected, account: ACCOUNT })
    expect(JSON.parse(calls[0]!.body)).toEqual({
      termsAcceptedAt: "2026-02-01T00:00:00.000Z",
      identityProof: { proof: "p" },
    })
  })
})

describe("attaching the card", () => {
  it("stores the commitment in the Vault before it tells the Card System", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, {
      "POST /v1/cards/attach": { body: { cardId: "c1", status: "active" } },
    })
    await c.find()
    await c.attachCard("c1")
    expect(log.at(-1)).toBe("setCard 0xcommit(c1,0xsalt-c1)")
    expect(JSON.parse(calls[0]!.body)).toEqual({ cardId: "c1", salt: "0xsalt-c1" })
  })
})

describe("funding", () => {
  it("sends the amount in base units", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain)
    await c.find()
    await c.fund(2500n)
    expect(log.at(-1)).toBe(`fund ${2500n * UNITS}`)
  })

  it("refuses an amount of zero", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain)
    await c.find()
    await expect(c.fund(0n)).rejects.toThrow(/amount_zero/)
  })
})

describe("the co-signed withdrawal", () => {
  const chunk = (n: string, cents: bigint) => ({
    amountCents: cents.toString(),
    amountUnits: (cents * UNITS).toString(),
    nonce: n,
    expiry: String(NOW + 600),
    signature: ["0x1", "0x2", "0x3", "0x4"],
  })

  it("sends every chunk the Card System signs, in order", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain, {
      "POST /v1/withdrawals": { body: { ok: true, chunks: [chunk("0xn1", 1000n), chunk("0xn2", 500n)] } },
    })
    await c.find()
    await c.withdrawFast(1500n)
    expect(JSON.parse(calls[0]!.body)).toEqual({ amountCents: "1500" })
    expect(log.at(-1)).toBe(`withdraw ${1000n * UNITS}:0xn1,${500n * UNITS}:0xn2`)
  })

  it("sends nothing when the Card System refuses, and says how much is withdrawable", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain, {
      "POST /v1/withdrawals": {
        status: 409,
        body: { ok: false, reason: "above_withdrawable", withdrawableCents: "300" },
      },
    })
    await c.find()
    const err = await c.withdrawFast(1500n).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WithdrawalRefused)
    expect(err).toMatchObject({ reason: "above_withdrawable", withdrawableCents: 300n })
    expect(log.some((l) => l.startsWith("withdraw"))).toBe(false)
  })
})

describe("the independent withdrawal", () => {
  it("requests an exit in base units with no Card System call", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c, calls } = client(chain)
    await c.find()
    await c.requestExit(900n)
    expect(log.at(-1)).toBe(`requestExit ${900n * UNITS}`)
    expect(calls).toHaveLength(0)
  })

  it("shows when the request applies", async () => {
    const f = fakeChain({ deployedAt: [0], state: state({ exitUnits: 900n * UNITS, exitApplyAt: BigInt(NOW + 3600) }) })
    const { c } = client(f.chain)
    await c.find()
    expect((await c.limits()).exit).toEqual({
      requestedCents: 900n,
      applyAt: BigInt(NOW + 3600),
      ready: false,
    })
  })

  it("will not pay out before the delay is over", async () => {
    const f = fakeChain({ deployedAt: [0], state: state({ exitUnits: 900n * UNITS, exitApplyAt: BigInt(NOW + 3600) }) })
    const { c } = client(f.chain)
    await c.find()
    await expect(c.exit()).rejects.toThrow(/exit_delay/)
    expect(f.log.some((l) => l.startsWith("exit"))).toBe(false)
  })

  it("pays out in chunks no larger than the token's transfer cap", async () => {
    const f = fakeChain({
      deployedAt: [0],
      maxNote: 400n * UNITS,
      state: state({ exitUnits: 900n * UNITS, exitApplyAt: BigInt(NOW - 1) }),
    })
    const { c } = client(f.chain)
    await c.find()
    await c.exit()
    expect(f.log.at(-1)).toBe(`exit ${[400n, 400n, 100n].map((x) => x * UNITS).join(",")}`)
  })

  it("has nothing to pay out without a request", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain)
    await c.find()
    await expect(c.exit()).rejects.toThrow(/exit_not_open/)
  })
})

describe("caps", () => {
  it("shows a pending change until its apply time, then applies it", () => {
    const s = state({
      pendingPerTxnUnits: 50n * UNITS,
      pendingPerDayUnits: 80n * UNITS,
      capsApplyAt: 1000n,
    })
    const before = effectiveCaps(s, 999n, UNITS)
    expect(before).toMatchObject({ perTxnCents: 500n, perDayCents: 1000n })
    expect(before.pending).toEqual({ perTxnCents: 50n, perDayCents: 80n, applyAt: 1000n })
    const after = effectiveCaps(s, 1000n, UNITS)
    expect(after).toMatchObject({ perTxnCents: 50n, perDayCents: 80n, pending: undefined })
  })

  it("requests new caps in base units", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain)
    await c.find()
    await c.requestCaps(100n, 200n)
    expect(log.at(-1)).toBe(`requestCaps ${100n * UNITS} ${200n * UNITS}`)
  })
})

describe("recovery", () => {
  it("finds the Vault from the master secret alone, keeps it, and names the new controller", async () => {
    const { chain, log } = fakeChain({ deployedAt: [1] })
    const { c } = client(chain)
    expect(await c.recoverVault("0xnew")).toBe(vaultHandle(1).address)
    expect(log.at(-1)).toBe("recover 0xnew")
    expect(c.vault?.address).toBe(vaultHandle(1).address)
  })

  it("finds nothing to recover when the secret has no Vault", async () => {
    const { chain, log } = fakeChain()
    const { c } = client(chain)
    expect(await c.recoverVault("0xnew")).toBeUndefined()
    expect(log.some((l) => l.startsWith("recover"))).toBe(false)
  })

  it("finds a Vault that an older program version deployed", async () => {
    const { chain } = fakeChain({ versions: 2, deployedOld: [0] })
    const { c } = client(chain)
    expect((await c.find())?.address).toBe(vaultHandle(0, 1).address)
  })

  it("deploys new Vaults under the current program version", async () => {
    const { chain, log } = fakeChain({ versions: 2 })
    const { c } = client(chain, { "POST /v1/vaults": { body: { vault: "v", status: "registered" } } })
    await c.setUp()
    expect(log).toContain("deploy 0")
  })

  it("registers a deployed Vault again when the Card System answers 401 to its first call", async () => {
    const { chain } = fakeChain({ deployedAt: [0] })
    let first = true
    const answers = meBody()
    const retried = new CardClient({
      chain,
      cardApiUrl: "https://card.example/",
      account: ACCOUNT,
      now: () => NOW,
      fetch: (async (url: string) => {
        const path = new URL(url).pathname
        if (path === "/v1/vaults") return new Response(JSON.stringify({ vault: "v", status: "registered" }))
        if (first) {
          first = false
          return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401 })
        }
        return new Response(JSON.stringify(answers))
      }) as unknown as typeof fetch,
    })
    await retried.find()
    expect((await retried.status()).application).toBe("approved")
  })

  it("asks the chain port to recover and to request a controller change", async () => {
    const { chain, log } = fakeChain({ deployedAt: [0] })
    const { c } = client(chain)
    await c.find()
    await c.recover("0xnew")
    await c.requestController("0xnext")
    expect(log.slice(-2)).toEqual(["recover 0xnew", "requestController 0xnext"])
  })
})

describe("card math", () => {
  it("splits an exit into chunks", () => {
    expect(splitExit(10n, 4n)).toEqual([4n, 4n, 2n])
    expect(splitExit(4n, 4n)).toEqual([4n])
    expect(splitExit(0n, 4n)).toEqual([])
  })

  it("has no whole cent below two decimals", () => {
    expect(unitsPerCentOf(18)).toBe(10n ** 16n)
    expect(() => unitsPerCentOf(1)).toThrow()
  })
})
