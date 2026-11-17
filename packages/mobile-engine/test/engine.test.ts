import { WalletError } from "@obsidion/core/errors"
import {
  createBalanceStore,
  createCatchUp,
  memoryBackend,
  memoryStore,
  openDatabase,
  task,
  type ReadonlyStore,
  type SipaDeposit,
} from "@obsidion/front-core"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Engine, FoundAccount, OpenedAccount } from "../src/app/engine"
import type { DepositReplay, HeldAddressState } from "../src/app/sipa"
import type { ActivityItem, EngineActivity } from "../src/protocol"
import { read, registration } from "./support/passkeyAnswers"
import {
  account,
  activity,
  ADDRESS,
  ATOMIC,
  BLOCK,
  booted,
  DAI,
  DAI_COIN,
  found,
  holding,
  NOBODY,
  NOTHING_YET,
  operations,
  PAYLINK,
  posted,
  REQUEST_LINK,
  ROLLUP,
  running,
  SCOPE,
  SENT,
  SETTLED,
  SIGN_IN,
  sipa,
  TOKEN,
} from "./harness"

let open: { engine: Engine; stop: () => void } | undefined
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
})

describe("engine state", () => {
  it("tells the app the wallet is loading, then where it runs", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(page.states).toEqual([
      { ...posted, wallet: "loading" },
      { ...posted, wallet: "ready", store: "opfs", rollupAddress: ROLLUP, identity: "l1" },
    ])
  })

  it("reports a failed boot by its code and boots again after the backoff", async () => {
    vi.useFakeTimers()
    const boots = [
      () => Promise.reject(new WalletError("config.invalid")),
      () => Promise.resolve(booted()),
    ]
    const page = (open = running(() => boots.shift()!()))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toEqual({
      ...posted,
      wallet: "failed",
      failure: { code: "config.invalid" },
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.wallet).toBe("ready")
  })

  it("says whether network fees are above the ClaimFPC's cap once an account signs in, a minute apart", async () => {
    vi.useFakeTimers()
    const reads = [false, true]
    const wallet = booted({ feesAboveCap: () => Promise.resolve(reads.shift() ?? true) })
    const page = (open = running(() => Promise.resolve(wallet)))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).not.toHaveProperty("feesAboveCap")
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.feesAboveCap).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.states.at(-1)?.feesAboveCap).toBe(true)
  })
})

describe("engine account", () => {
  it("adds the deposit to the account once a screen asks for the coins, and not before", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(page.balance()).toBeDefined())
    expect(page.states.at(-1)?.account).not.toHaveProperty("deposit")
    expect(await page.request("depositAction", '{"action":"coins"}')).toEqual({
      ok: true,
      value: null,
    })
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.deposit).toEqual({
        coins: [
          {
            token: DAI_COIN.address,
            symbol: "DAI",
            decimals: 18,
            settlesIn: DAI_COIN.settlesIn,
            swapped: false,
          },
        ],
      }),
    )
  })

  it("shows the account and its balance, complete while its deposits are stored and the figure was read after the last", async () => {
    vi.useFakeTimers()
    const replay = memoryStore<DepositReplay>({ stored: false })
    const held = account({ tag: "ada", sipa: sipa({ replay }) })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: true,
      value: { address: ADDRESS, tag: "ada" },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account).toEqual({
      address: ADDRESS,
      tag: "ada",
      balance: { ...DAI, ...SETTLED, complete: false },
      activity: NOTHING_YET,
      contacts: NOBODY,
      actions: expect.objectContaining({ send: "open", withdraw: "open" }),
    })
    replay.set({ stored: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
    // A deposit stored after the figure was read: the figure may lack it until a later read.
    replay.set({ stored: true, storedAt: Date.now() + 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: false })
    await vi.advanceTimersByTimeAsync(1)
    await held.activity.scan.refreshBalance()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
  })

  it("shows the address the account holds from its sign-in, and its broadcast as the records hold it", async () => {
    const shown = {
      address: "0x00000000000000000000000000000000000000aa",
      name: "ada.zk.money",
      source: "pool",
    } as const
    const records = memoryStore({
      records: [
        {
          sipaAddress: shown.address,
          phase: "broadcast",
          amount: "0",
          broadcast: {
            kind: "deposit",
            source: { type: "slot" },
            state: "landed",
            createdAt: 1,
            failures: 0,
          },
        } as unknown as SipaDeposit,
      ],
      loaded: true,
      failed: false,
    })
    const address = {
      state: memoryStore<HeldAddressState>({ handingOut: false, capped: false, address: shown }),
      handOut: () => Promise.resolve(),
      drop: () => Promise.resolve(),
    }
    const page = (open = running(holding(account({ sipa: sipa({ address, records }) }))))
    await page.settled()
    expect(page.states.at(-1)?.account).toBeUndefined()
    await page.request("signIn", SIGN_IN)
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.deposit).toEqual({
        address: { ...shown, broadcast: { state: "landed" }, phase: "ready" },
      }),
    )
  })

  it("starts no Runtime for a sign-in that lands after the engine closed", async () => {
    const visible = memoryStore(true)
    let watchers = 0
    const watched: ReadonlyStore<boolean> = {
      ...visible.readonly,
      subscribe(listener) {
        watchers++
        const off = visible.subscribe(listener)
        return () => {
          watchers--
          off()
        }
      },
    }
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(
      () => Promise.resolve(booted({ find: () => Promise.resolve(opening) })),
      undefined,
      watched,
    )
    const reply = page.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(land).toBeDefined())
    page.stop()
    page.engine.close()
    land(account())
    expect(await reply).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(watchers).toBe(0)
  })

  it("marks what the page replays none of at sign-in", async () => {
    const held = account()
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(held.milestones.reached("movesReplayed")).toBe(true)
    expect(held.milestones.reached("oldVersionsRead")).toBe(true)
    expect(held.milestones.reached("depositsReplayed")).toBe(false)
  })

  it("runs the account's deposit Tasks from its sign-in until the engine closes", async () => {
    vi.useFakeTimers()
    let runs = 0
    const scan = task("sipaScan", {
      needs: {},
      every: 12_000,
      run: async () => void runs++,
    })
    const page = running(holding(account({ sipa: sipa({ tasks: [scan] }) })))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(runs).toBe(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toBe(1)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(runs).toBe(2)
    page.stop()
    page.engine.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runs).toBe(2)
  })

  it("lets a refused sign-in try again, and opens one account for the page's life", async () => {
    const answers = [
      () => Promise.reject(new NoWalletForPasskeyError()),
      () => Promise.resolve(found()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => answers.shift()!() }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: {
        code: "unknown",
        detail: expect.any(String),
        refusal: { name: "NoWalletForPasskeyError", message: expect.any(String) },
      },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  /** A wallet whose PXE holds another account, then the wallet booted after it. */
  const staleThenFresh = () => {
    const boots = [
      () => Promise.resolve(booted({ find: () => Promise.resolve(found(account(), true)) })),
      holding(account({ tag: "fresh" })),
    ]
    return () => boots.shift()!()
  }
  const fresh = { ok: true, value: { address: ADDRESS, tag: "fresh" } }

  it("empties a PXE that holds another account before it opens this one", async () => {
    let data = "another account's"
    const page = (open = running(staleThenFresh(), async () => void (data = "none")))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
    expect(data).toBe("none")
    expect(page.states.at(-1)).toMatchObject({ wallet: "ready", account: { tag: "fresh" } })
  })

  it("boots the wallet again when the PXE could not be emptied, so a later sign-in can", async () => {
    const removals = [() => Promise.reject(new WalletError("unknown")), () => Promise.resolve()]
    const page = (open = running(staleThenFresh(), () => removals.shift()!()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "unknown" },
    })
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
  })

  it.each([
    { name: "answers", removeData: () => Promise.resolve(), reply: { ok: true, value: null } },
    {
      name: "says its delete failed",
      removeData: () => Promise.reject(new WalletError("unknown")),
      reply: { ok: false, failure: { code: "unknown" } },
    },
  ])("a sign-out $name and reloads the page", async ({ removeData, reply }) => {
    const page = (open = running(() => Promise.resolve(booted()), removeData))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toEqual(reply)
    expect(page.reloads()).toBe(1)
  })
})

describe("engine balance", () => {
  it.each([
    { name: "a cold start shows no figure", stored: undefined, shown: undefined },
    {
      name: "an earlier launch's figure shows at once, updating,",
      stored: 5n,
      shown: { ...DAI, ...SETTLED, atomic: "5", complete: true, updating: true },
    },
  ])("$name until a read lands, through the reads that fail", async ({ stored, shown }) => {
    vi.useFakeTimers()
    const db = openDatabase(memoryBackend())
    if (stored !== undefined)
      await createBalanceStore({ db, now: Date.now }).write(SCOPE, TOKEN, stored, BLOCK - 1)
    // This launch begins after the earlier one's read.
    await vi.advanceTimersByTimeAsync(1)
    let fails = true
    const read = async () => {
      if (fails) throw new WalletError("balance.unread")
      return ATOMIC
    }
    const page = (open = running(holding(account({}, { db, read }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual(shown)
    // The scan tries again on its backoff.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(page.balance()).toEqual(shown)
    fails = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
  })

  it("reports the boot sync's progress over the deposits it replays, and ends it once they are in", async () => {
    vi.useFakeTimers()
    const catchUp = createCatchUp()
    let replayed!: () => void
    const claim = task("sipaClaim", {
      needs: {},
      every: "once",
      async run() {
        // As the claim reports the sweeps it has settled, then marks them replayed.
        held.milestones.progress("deposits", 21, 50)
        await new Promise<void>((done) => (replayed = done))
        held.milestones.mark("depositsReplayed")
      },
    })
    const held = account({ sipa: sipa({ tasks: [claim] }) }, { catchUp })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    // A scan that rebuilds the history before the first balance opens the boot sync.
    const rebuilt = catchUp.begin()
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    rebuilt()
    expect(page.balance()).toEqual({
      ...DAI,
      ...SETTLED,
      complete: true,
      syncing: true,
      progress: 0.42,
    })
    replayed()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
  })
})

describe("engine payments", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  const IN_FLIGHT = { ok: false, failure: { code: "operation.running" } }

  it.each([
    { method: "findTag", params: '{"tag":"bob"}', value: { tag: "bob", payable: true } },
    { method: "send", params: PAYMENT, value: SENT },
    { method: "createPaylink", params: '{"amount":"5"}', value: PAYLINK },
    { method: "createRequestLink", params: '{"amount":""}', value: REQUEST_LINK },
  ])("$method replies with what the signed-in account made", async ({ method, params, value }) => {
    const page = (open = running(holding(account())))
    await page.settled()
    // No account yet: the request fails at once, where the account's own wait would hold it.
    expect(await page.request(method, params)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    await page.request("signIn", SIGN_IN)
    expect(await page.request(method, params)).toEqual({ ok: true, value })
  })

  it.each([
    { method: "send", params: PAYMENT, summary: "$5 to @bob" },
    { method: "createPaylink", params: '{"amount":"5"}', summary: "$5 paylink" },
  ])("names a $method operation with its dollar amount", async ({ method, params, summary }) => {
    const held = account()
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request(method, params)).toMatchObject({ ok: true })
    expect(held.operations.view.get().records).toMatchObject([{ summary }])
  })

  it("refuses a second payment until the first one's transaction is in a block", async () => {
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const sends = [
      { ...SENT, included },
      { ...SENT, included: Promise.resolve() },
    ]
    const held = account({ send: () => Promise.resolve(sends.shift()!) })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    // The node has the first payment, and no block does yet.
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(held.operations.running.get()).toMatchObject([
      { flow: "send", state: "sent", txHash: SENT.txHash },
    ])
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    include()
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("refuses a second payment while the first one proves", async () => {
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    const send = async () => {
      await taken
      return { ...SENT, included: Promise.resolve() }
    }
    const page = (open = running(holding(account({ send }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const first = page.request("send", PAYMENT)
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    take()
    expect(await first).toEqual({ ok: true, value: SENT })
  })

  it("fails what an earlier launch left unsent, and holds payments until what it sent settles", async () => {
    vi.useFakeTimers()
    const earlier = operations()
    const before = async (operationId: string, event: Parameters<typeof earlier.apply>[1]) => {
      await earlier.begin({ operationId, flow: "send", summary: "$1 to @bob" }, 1_000)
      await earlier.apply(operationId, event)
      earlier.release(operationId)
    }
    await before("cut-off", { type: "proving", at: 1_000 })
    await before("on-chain", { type: "sent", txHash: SENT.txHash })
    let receipt: { blockNumber: number } | undefined
    const node = { getTxReceipt: () => Promise.resolve(receipt) } as never
    const page = (open = running(holding(account({ operations: earlier, node }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    const record = (id: string) => earlier.view.get().records.find((r) => r.operationId === id)
    expect(record("cut-off")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    receipt = { blockNumber: BLOCK }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(record("on-chain")?.state).toBe("settled")
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("takes the next payment after one the page refused", async () => {
    const sends = [
      () => Promise.reject(new WalletError("tx.failed")),
      () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
    ]
    const page = (open = running(holding(account({ send: () => sends.shift()!() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toEqual({
      ok: false,
      failure: { code: "tx.failed" },
    })
    // The refused payment gave its background time back.
    expect(page.holds).toEqual([true, false])
    expect(page.states.at(-1)?.busy).toBeUndefined()
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("reads the balance again once a payment's transaction is in a block, ahead of its poll", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const figures = [ATOMIC, 7n]
    const held = account(
      { send: () => Promise.resolve({ ...SENT, included }) },
      { read: () => Promise.resolve(figures.shift() ?? 7n) },
    )
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe(ATOMIC.toString())
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
  })

  it("lists the transfer a payment made once it is in a block, ahead of the scan's cadence", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const list = memoryStore<EngineActivity>({ items: [], complete: false })
    const sent: ActivityItem = {
      id: SENT.txHash,
      ts: 1,
      direction: "out",
      pending: false,
      kind: "transfer",
      state: "success",
      counterparty: { tag: "bob" },
    }
    let chain: ActivityItem[] = []
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
      activity: activity(list.readonly, () => list.set({ items: chain, complete: true })),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [], complete: true })
    await page.request("send", PAYMENT)
    chain = [sent]
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [sent], complete: true })
  })

  it("sweeps the links once the deposits are replayed, and again once a payment is in a block", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    let replayed!: () => void
    const row = {
      ts: 1,
      direction: "out",
      pending: false,
      state: "success",
      created: true,
    } as const
    const link = (id: string): ActivityItem => ({ ...row, id, kind: "paylink", title: "Paylink" })
    const list = memoryStore(NOTHING_YET)
    let chain = [link("0x0a")]
    const claim = task("sipaClaim", {
      needs: {},
      every: "once",
      async run() {
        await new Promise<void>((done) => (replayed = done))
        held.milestones.mark("depositsReplayed")
      },
    })
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
      sipa: sipa({ tasks: [claim] }),
      activity: activity(
        list.readonly,
        () => held.milestones.mark("firstBalance"),
        () => list.set({ items: chain, complete: true }),
      ),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(page.states.at(-1)?.account?.activity).toEqual(NOTHING_YET)
    replayed()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity?.items).toEqual(chain)
    await page.request("send", PAYMENT)
    chain = [...chain, link(PAYLINK.txHash)]
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity?.items).toEqual(chain)
  })

  it("sweeps the links with the account's own wallet, account, token and contracts", async () => {
    vi.useFakeTimers()
    const services = {
      wallet: { is: "wallet" },
      account: { is: "account" },
      token: { is: "token" },
      contractService: { is: "contractService" },
    } as unknown as OpenedAccount["services"]
    const swept: unknown[] = []
    const base = activity(memoryStore(NOTHING_YET).readonly, () =>
      held.milestones.mark("firstBalance"),
    )
    const claim = task("sipaClaim", {
      needs: {},
      every: "once",
      run: async () => held.milestones.mark("depositsReplayed"),
    })
    const held = account({
      services,
      sipa: sipa({ tasks: [claim] }),
      activity: { ...base, links: (values) => (swept.push(values), base.links(values)) },
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(swept).toEqual([services])
  })
})

describe("engine lifecycle", () => {
  it("pauses the balance's poll while the app is in the background, and reads it once on return", async () => {
    vi.useFakeTimers()
    let reads = 0n
    // Each pass of the transfer scan stores a read.
    const held = account({}, { read: () => Promise.resolve(++reads) })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    page.hear("background")
    const hidden = BigInt(page.balance()!.atomic)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.balance()?.atomic).toBe(hidden.toString())
    page.hear("foreground")
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.balance()?.atomic).toBe((hidden + 1n).toString())
  })

  it.each([
    { method: "send", params: '{"amount":"5","tag":"bob"}', value: SENT },
    { method: "createPaylink", params: '{"amount":"5"}', value: PAYLINK },
  ] as const)(
    "has the app hold background time while $method proves, until the node has it",
    async ({ method, params, value }) => {
      let take!: () => void
      const taken = new Promise<void>((resolve) => (take = resolve))
      const page = (open = running(
        holding(
          account({
            [method]: () => taken.then(() => ({ ...value, included: Promise.resolve() })),
          }),
        ),
      ))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      const reply = page.request(method, params)
      await vi.waitFor(() => expect(page.states.at(-1)?.busy).toEqual({ work: [method] }))
      expect(page.holds).toEqual([true])
      take()
      expect(await reply).toEqual({ ok: true, value })
      expect(page.states.at(-1)?.busy).toBeUndefined()
      expect(page.holds).toEqual([true, false])
    },
  )

  it("keeps a payment's operation running while the app is away, inside the background time it holds", async () => {
    const IN_FLIGHT = { ok: false, failure: { code: "operation.running" } }
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    // The node has the payment once `take` runs. No block has it before the test ends.
    const held = account({
      send: () => taken.then(() => ({ ...SENT, included: new Promise(() => {}) })),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", '{"amount":"5","tag":"bob"}')
    await vi.waitFor(() =>
      expect(held.operations.running.get()).toMatchObject([{ flow: "send", state: "local" }]),
    )
    // The app holds its background time while the operation runs.
    expect(page.holds).toEqual([true])
    page.hear("background")
    page.hear("expired")
    expect(page.states.at(-1)?.busy).toEqual({ work: ["send"], interrupted: true })
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    page.hear("foreground")
    take()
    expect(await reply).toEqual({ ok: true, value: SENT })
    expect(held.operations.running.get()).toMatchObject([
      { flow: "send", state: "sent", txHash: SENT.txHash },
    ])
    expect(page.holds).toEqual([true, false])
    expect(page.states.at(-1)?.busy).toBeUndefined()
  })
})

describe("engine requests", () => {
  const ready = () => Promise.resolve(booted())
  const unknown = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }

  it.each([
    { method: "blockNumber", params: "null", boot: ready, reply: { ok: true, value: BLOCK } },
    {
      method: "blockNumber",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: false, failure: { code: "wallet.notReady" } },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("engine passkey creation", () => {
  const recording = (userHandle: string) =>
    JSON.stringify({ userHandle, created: registration(), read })
  const ADA = bytesToHex(encodeUserHandle("ada"))
  const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }

  it.each([
    {
      name: "holds a recorded creation for the account that follows",
      method: "createPasskeyFromRecord",
      params: recording(ADA),
      reply: { ok: true, value: null },
    },
    {
      name: "refuses a recording whose passkey carries no name",
      method: "createPasskeyFromRecord",
      params: recording("00"),
      reply: refused,
    },
    {
      name: "refuses a creation with no app to ask",
      method: "createPasskey",
      params: JSON.stringify({ name: "ada" }),
      reply: refused,
    },
  ])("$name", async ({ method, params, reply }) => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(await page.request(method, params)).toEqual(reply)
  })

  it("says a passkey was saved when the creation fails after iOS saved it", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const noRead = JSON.stringify({ userHandle: ADA, created: registration() })
    expect(await page.request("createPasskeyFromRecord", noRead)).toEqual({
      ok: false,
      failure: { code: "invariant", detail: expect.any(String), passkeyWritten: true },
    })
  })

  it("refuses a passkey once an account has signed in, since the app signs with the new one", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPasskeyFromRecord", recording(ADA))).toEqual(refused)
  })
})
