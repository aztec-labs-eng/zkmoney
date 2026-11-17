import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  createBalanceStore,
  createCatchUp,
  createOperations,
  memoryBackend,
  memoryStore,
  openDatabase,
  SHORT_LINK_GIVE_UP_MS,
  SHORT_LINK_RETRY_MS,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  BootedWallet,
  DepositPass,
  Engine,
  FoundAccount,
  OpenedAccount,
} from "../src/app/engine"
import type { ActivityItem, EngineActivity, EngineState } from "../src/protocol"
import {
  account,
  activity,
  ADDRESS,
  ATOMIC,
  BLOCK,
  booted,
  CHAIN_NOW,
  CLAIMED,
  DAI,
  found,
  FRAGMENT,
  FUNDED,
  holding,
  linkReader,
  NOBODY,
  NOTHING_YET,
  operations,
  PAYLINK,
  posted,
  REQUEST_LINK,
  ROLLUP,
  running,
  SCOPE,
  SEED,
  SENT,
  SETTLED,
  SHORT,
  SIGN_IN,
  TOKEN,
} from "./harness"
import { read, registration } from "./support/passkeyAnswers"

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
  it("shows the account and its balance, complete while the last pass stored every deposit", async () => {
    vi.useFakeTimers()
    let endFirst!: (pass: DepositPass) => void
    const passes: Promise<DepositPass>[] = [
      new Promise((resolve) => (endFirst = resolve)),
      Promise.resolve("settling"),
      Promise.resolve("stored"),
      Promise.resolve("short"),
    ]
    const held = account({
      tag: "ada",
      replayDeposits: () => passes.shift() ?? Promise.resolve("stored"),
    })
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
    // A pass that fell short is tried again, and one that waits on L2 looks again within a minute.
    endFirst("short")
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: false })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
    // The pass a minute later falls short, so a deposit may be missing again.
    await vi.advanceTimersByTimeAsync(50_000)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: false })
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

  it("marks what the page replays none of at sign-in, and the deposits replayed once a pass does not fall short", async () => {
    vi.useFakeTimers()
    const passes: DepositPass[] = ["short", "settling"]
    const held = account({ replayDeposits: () => Promise.resolve(passes.shift() ?? "stored") })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(held.milestones.reached("movesReplayed")).toBe(true)
    expect(held.milestones.reached("oldVersionsRead")).toBe(true)
    expect(held.milestones.reached("depositsReplayed")).toBe(false)
    // A pass that waits on L2 has stored every deposit the chain holds so far.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(held.milestones.reached("depositsReplayed")).toBe(true)
  })

  it.each([
    { name: "on the first pass", storingPass: 1, readFails: false, ends: "stored" },
    // The balance stays unread through the pass after it, which finds nothing new to store.
    {
      name: "on a later pass, with the balance unread",
      storingPass: 2,
      readFails: true,
      ends: "stored",
    },
    // Its read lands before the pass ends, which then waits on L2.
    {
      name: "on a later pass that waits on L2",
      storingPass: 2,
      readFails: false,
      ends: "settling",
    },
  ] as const)(
    "calls no balance complete over a figure older than a deposit stored $name",
    async ({ storingPass, readFails, ends }) => {
      vi.useFakeTimers()
      let passes = 0
      let stored = false
      let failing = false
      let statesAtStore = Infinity
      let statesAtEnd = Infinity
      const balanceRead = async () => {
        if (failing) throw new WalletError("balance.unread")
        return stored ? 100n : 0n
      }
      const held = account(
        {
          async replayDeposits(_signal, reread) {
            passes++
            if (passes > storingPass + 1) failing = false
            if (passes !== storingPass) return "stored"
            stored = true
            failing = readFails
            statesAtStore = page.states.length
            // As the claim does: a balance it cannot read leaves its pass short.
            const read = await bestEffort(
              "balance.unread",
              reread().then(() => true),
            )
            statesAtEnd = page.states.length
            return read ? ends : "short"
          },
        },
        { read: balanceRead },
      )
      const page = running(holding(held))
      open = page
      await vi.advanceTimersByTimeAsync(0)
      await page.request("signIn", SIGN_IN)
      // The scan reads the balance again on its backoff, which reaches a minute.
      await vi.advanceTimersByTimeAsync(240_000)
      expect(page.balance()).toEqual({ ...DAI, ...SETTLED, atomic: "100", complete: true })
      const complete = (to?: number) =>
        page.states
          .slice(statesAtStore, to)
          .flatMap((s) => (s.account?.balance?.complete ? [s.account.balance.atomic] : []))
      // None while the pass that stored it runs, and none over a figure that lacks it.
      expect(complete(statesAtEnd)).toEqual([])
      expect(new Set(complete())).toEqual(new Set(["100"]))
    },
  )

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
    let replayed!: (pass: DepositPass) => void
    const held = account(
      {
        replayDeposits() {
          // As the claim reports the sweeps it has settled.
          held.milestones.progress("deposits", 21, 50)
          return new Promise((done) => (replayed = done))
        },
      },
      { catchUp },
    )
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
      complete: false,
      syncing: true,
      progress: 0.42,
    })
    replayed("stored")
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
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
      replayDeposits: () => new Promise((resolve) => (replayed = () => resolve("stored"))),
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
    const held = account({
      services,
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

  it("has the app hold background time while a claim proves, until the node has it", async () => {
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    const held = account({
      claimLink: () => taken.then(() => ({ ...CLAIMED, landed: Promise.resolve() })),
    })
    const boot = booted({ links: linkReader().reader, find: () => Promise.resolve(found(held)) })
    const page = (open = running(() => Promise.resolve(boot)))
    await page.settled()
    await page.request(
      "openLink",
      JSON.stringify({ url: `https://wallet.zk.money/link#${FRAGMENT}` }),
    )
    await vi.waitFor(() => expect(page.states.at(-1)?.openLink?.status).toBe("unclaimed"))
    await page.request("signIn", SIGN_IN)
    const id = page.states.at(-1)!.openLink!.id
    const reply = page.request("claimPaylink", JSON.stringify({ id }))
    await vi.waitFor(() => expect(page.states.at(-1)?.busy).toEqual({ work: ["claimPaylink"] }))
    expect(page.holds).toEqual([true])
    take()
    expect(await reply).toEqual({ ok: true, value: CLAIMED })
    expect(page.states.at(-1)?.busy).toBeUndefined()
    expect(page.holds).toEqual([true, false])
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
    {
      method: "openLink",
      params: JSON.stringify({ url: `https://zk.money/p#${FRAGMENT}` }),
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: true, value: null },
    },
    {
      method: "closeLink",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: true, value: null },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("classifyInput", () => {
  const text = (value: string) => JSON.stringify({ text: value })

  it("reads a text on a page whose wallet has not started", async () => {
    const page = (open = running(() => Promise.reject(new WalletError("wallet.notReady"))))
    await page.settled()
    expect(await page.request("classifyInput", text("@bob"))).toEqual({
      ok: true,
      value: { kind: "search", tag: "bob" },
    })
  })

  it("reads a text against the signed-in account", async () => {
    const page = (open = running(holding(account({ tag: "bob" }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("classifyInput", text("@bob"))).toEqual({
      ok: true,
      value: { kind: "error", reason: "ownTag" },
    })
    expect(await page.request("classifyInput", text(ADDRESS))).toEqual({
      ok: true,
      value: { kind: "error", reason: "ownAddress" },
    })
  })
})

describe("openLink", () => {
  const url = (value: string) => JSON.stringify({ url: value })
  /** The view the app is shown of FRAGMENT's read. */
  const shown = {
    flavor: "direct",
    status: "unclaimed",
    amount: "12.5",
    memo: "lunch",
    senderTag: "ada",
    tx: "0x0f",
    claimableFrom: 100,
    claimableUntil: 200,
    chainNow: CHAIN_NOW,
    noteRead: true,
  }
  const resolving = { flavor: "direct", status: "resolving", noteRead: false }
  const linkOf = (page: { states: EngineState[] }) => page.states.at(-1)?.openLink
  afterEach(() => vi.restoreAllMocks())

  it("opens a link before any account signs in, and shows none of it", async () => {
    vi.useFakeTimers()
    const said: unknown[] = []
    for (const method of ["log", "info", "debug", "warn", "error"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void said.push(...args))
    const links = linkReader()
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("openLink", url(`https://wallet.zk.money/link#${FRAGMENT}`))).toEqual(
      {
        ok: true,
        value: null,
      },
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...shown })
    expect(page.states.at(-1)?.account).toBeUndefined()
    expect(links.viewed).toEqual([FRAGMENT])
    const heard = JSON.stringify([page.states, said])
    expect(heard).not.toContain(FRAGMENT)
    expect(heard).not.toContain(FUNDED.tokenAddress)
  })

  it("opens a link while the wallet boots, once it has", async () => {
    let boot!: (wallet: BootedWallet) => void
    const page = (open = running(() => new Promise((resolve) => (boot = resolve))))
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving })
    boot(booted())
    await vi.waitFor(() => expect(linkOf(page)?.status).toBe("unclaimed"))
  })

  it("opens a link on the legacy claim page", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    await page.request("openLink", url(`https://paylink.zk.money/claim#${FRAGMENT}`))
    await vi.waitFor(() => expect(linkOf(page)).toEqual({ id: expect.any(String), ...shown }))
  })

  it("looks a short link up every 5 s, and opens it once its transaction lands", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: 2 })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(0)
    const id = linkOf(page)?.id
    expect(linkOf(page)).toEqual({ id, ...resolving })
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(2)
    expect(linkOf(page)).toEqual({ id, ...resolving })
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(3)
    expect(linkOf(page)).toEqual({ id, ...shown })
    expect(JSON.stringify(page.states)).not.toContain(SHORT)
  })

  it("refuses a short link made with another version, and looks no further", async () => {
    vi.useFakeTimers()
    const links = linkReader({ refuse: true })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status: "refused" })
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(1)
  })

  it("gives a short link up when its transaction has not landed in ten minutes", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(SHORT_LINK_GIVE_UP_MS)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status: "notFound" })
    const asked = links.asked()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(asked)
  })

  it.each([
    ["a fragment cut short", "malformed", `https://wallet.zk.money/link#${FRAGMENT.slice(0, 20)}`],
    [
      "a request link",
      "refused",
      `https://zk.money/r#${encodeLinkFragment(LinkKind.Request, SEED)}`,
    ],
    ["a link on another host", "refused", `https://zk.money.example.com/p#${FRAGMENT}`],
    ["text that is not a URL", "refused", "zk.money"],
  ])("shows %s as %s, and reads nothing", async (_, status, link) => {
    const links = linkReader()
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await page.settled()
    expect(await page.request("openLink", url(link))).toEqual({ ok: true, value: null })
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status })
    expect(links.viewed).toEqual([])
  })

  it("replaces an open link with the next, and closes it on closeLink", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    const first = linkOf(page)?.id
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.not.stringMatching(first!), ...shown })
    const asked = links.asked()
    expect(await page.request("closeLink")).toEqual({ ok: true, value: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(asked)
  })
})

describe("pendingLink", () => {
  const url = (value: string) => JSON.stringify({ url: value })
  const latest = (page: { states: EngineState[] }) => page.states.at(-1)
  /** A page with a link opened before any account signed in. */
  async function openedSignedOut() {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    await page.request("openLink", url(`https://wallet.zk.money/link#${FRAGMENT}`))
    await vi.waitFor(() => expect(latest(page)?.openLink?.status).toBe("unclaimed"))
    return { page, id: latest(page)!.openLink!.id }
  }

  it("keeps a link opened signed out pending through sign-in, still open", async () => {
    const { page, id } = await openedSignedOut()
    expect(latest(page)?.pendingLink).toEqual({ id })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(latest(page)?.account).toBeDefined())
    expect(latest(page)?.pendingLink).toEqual({ id })
    expect(latest(page)?.openLink).toMatchObject({ id, status: "unclaimed", amount: "12.5" })
    expect(JSON.stringify(page.states)).not.toContain(FRAGMENT)
  })

  it("holds no pending link for a link opened signed in, and drops one it replaces", async () => {
    const { page } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    await vi.waitFor(() => expect(latest(page)?.openLink?.status).toBe("unclaimed"))
    expect(latest(page)?.pendingLink).toBeUndefined()
  })

  it("forgets the pending link on forgetPendingLink, and leaves it open", async () => {
    const { page, id } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("forgetPendingLink")).toEqual({ ok: true, value: null })
    expect(latest(page)?.pendingLink).toBeUndefined()
    expect(latest(page)?.openLink?.id).toBe(id)
  })

  it("forgets the pending link when the app closes it", async () => {
    const { page } = await openedSignedOut()
    await page.request("closeLink")
    expect(latest(page)?.openLink).toBeUndefined()
    expect(latest(page)?.pendingLink).toBeUndefined()
  })

  it("forgets the pending link on sign-out", async () => {
    const { page } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    await page.request("signOut")
    expect(latest(page)?.pendingLink).toBeUndefined()
    expect(latest(page)?.openLink).toBeUndefined()
    expect(page.reloads()).toBe(1)
  })
})

describe("claimPaylink", () => {
  const url = JSON.stringify({ url: `https://wallet.zk.money/link#${FRAGMENT}` })
  const latest = (page: { states: EngineState[] }) => page.states.at(-1)
  /** A page with a link opened signed out, then `held` signed in. */
  async function opened(held: OpenedAccount, links = linkReader()) {
    const boot = booted({ links: links.reader, find: () => Promise.resolve(found(held)) })
    const page = (open = running(() => Promise.resolve(boot)))
    await page.settled()
    await page.request("openLink", url)
    await vi.waitFor(() => expect(latest(page)?.openLink?.status).toBe("unclaimed"))
    await page.request("signIn", SIGN_IN)
    const id = latest(page)!.openLink!.id
    return { page, id, claim: () => page.request("claimPaylink", JSON.stringify({ id })) }
  }
  const reverted = (message: string) => () => Promise.reject(new Error(message))

  it("claims the open link as an operation, and forgets it as pending once the claim lands", async () => {
    let land!: () => void
    const landed = new Promise<void>((resolve) => (land = resolve))
    const claimLink = vi.fn<OpenedAccount["claimLink"]>(async (_, __, gate) => {
      await gate()
      return { ...CLAIMED, landed }
    })
    const held = account({ claimLink })
    const links = linkReader()
    const { page, id, claim } = await opened(held, links)

    expect(await claim()).toEqual({ ok: true, value: CLAIMED })
    expect(claimLink).toHaveBeenCalledWith(
      FRAGMENT,
      expect.objectContaining({ operationId: expect.any(String) }),
      expect.any(Function),
    )
    expect(held.operations.running.get()).toMatchObject([
      { flow: "paylink-claim", state: "sent", txHash: CLAIMED.txHash },
    ])
    await vi.waitFor(() => expect(latest(page)?.openLink?.claim).toEqual({ phase: "sent" }))
    expect(latest(page)?.pendingLink).toEqual({ id })
    const reads = links.viewed.length
    land()
    await vi.waitFor(() => expect(latest(page)?.pendingLink).toBeUndefined())
    expect(latest(page)?.openLink).toMatchObject({ id, claim: { phase: "sent" } })
    expect(links.viewed.length).toBeGreaterThan(reads)
    expect(JSON.stringify(page.states)).not.toContain(FRAGMENT)
  })

  it.each([
    [
      "another claim or the refund spent it",
      "Transaction reverted: Existing nullifier",
      "paylink.claimed",
    ],
    ["its window has closed", "Invalid expiration timestamp", "paylink.windowClosed"],
    ["its window has not opened", "Assertion failed: window not open", "paylink.notClaimableYet"],
  ])(
    "fails by the link's refusal when %s, and keeps the link pending",
    async (_, message, code) => {
      const { page, id, claim } = await opened(account({ claimLink: reverted(message) }))

      expect(await claim()).toEqual({ ok: false, failure: { code, detail: message } })
      await vi.waitFor(() =>
        expect(latest(page)?.openLink?.claim).toEqual({
          phase: "failed",
          failure: { code, detail: message },
        }),
      )
      expect(latest(page)?.pendingLink).toEqual({ id })
    },
  )

  it("fails the claim the link refused once the node had it", async () => {
    const landed = reverted("Transaction reverted: Existing nullifier")
    const { page, id, claim } = await opened(
      account({ claimLink: () => Promise.resolve({ ...CLAIMED, landed: landed() }) }),
    )

    expect(await claim()).toEqual({ ok: true, value: CLAIMED })
    await vi.waitFor(() =>
      expect(latest(page)?.openLink?.claim).toMatchObject({
        phase: "failed",
        failure: { code: "paylink.claimed" },
      }),
    )
    expect(latest(page)?.pendingLink).toEqual({ id })
  })

  it("refuses a claim while a payment is on its way, and leaves the link as it was", async () => {
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const held = account({ send: () => Promise.resolve({ ...SENT, included }) })
    const { page, claim } = await opened(held)
    await page.request("send", JSON.stringify({ amount: "5", tag: "bob" }))

    expect(await claim()).toEqual({ ok: false, failure: { code: "operation.running" } })
    expect(latest(page)?.openLink).not.toHaveProperty("claim")
    include()
  })

  it("refuses a claim of a link that is not open", async () => {
    const { page } = await opened(account())

    expect(await page.request("claimPaylink", JSON.stringify({ id: "other" }))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("leaves a claim the app died in to fail, and the next launch claims the link", async () => {
    const entries = new Map<string, string>()
    const launch = () =>
      createOperations({ db: openDatabase(memoryBackend(entries)), now: Date.now })
    const earlier = launch()
    let proved!: (operationId: string) => void
    const proving = new Promise<string>((resolve) => (proved = resolve))
    const dying = account({
      operations: earlier,
      claimLink: async (_, op) => {
        await earlier.apply(op.operationId, { type: "proving", at: Date.now() })
        proved(op.operationId)
        return new Promise<never>(() => {})
      },
    })
    const first = await opened(dying)
    void first.claim()
    const cut = await proving
    await vi.waitFor(() =>
      expect(latest(first.page)?.openLink?.claim).toEqual({ phase: "running" }),
    )
    first.page.stop()
    first.page.engine.close()

    const later = launch()
    const next = await opened(account({ operations: later }))
    await vi.waitFor(async () =>
      expect(await later.get(cut)).toMatchObject({ state: "failed", cause: "interrupted" }),
    )
    expect(await next.claim()).toEqual({ ok: true, value: CLAIMED })
    await vi.waitFor(() => expect(latest(next.page)?.openLink?.claim).toEqual({ phase: "sent" }))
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
