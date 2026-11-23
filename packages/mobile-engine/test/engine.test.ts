import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  createBalanceStore,
  createCatchUp,
  memoryBackend,
  memoryStore,
  openDatabase,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  BootedWallet,
  DepositPass,
  Engine,
  FoundAccount,
  OpenedAccount,
} from "../src/app/engine"
import type { Ending, Inclusion } from "../src/app/paymentStage"
import type { ActivityItem, EngineActivity, EngineState } from "../src/protocol"
import {
  account,
  activity,
  ADDRESS,
  ATOMIC,
  BLOCK,
  booted,
  DAI,
  found,
  holding,
  MINED,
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

  it("says when a failed boot could not reach the network", async () => {
    vi.useFakeTimers()
    const offline = new TypeError("Load failed")
    const boots = [
      () => Promise.reject(offline),
      () => Promise.reject(new WalletError("config.invalid")),
    ]
    const page = (open = running(() => boots.shift()!()))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.failure).toEqual({
      code: "unknown",
      detail: offline.message,
      unreachable: true,
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.failure).toEqual({ code: "config.invalid" })
  })

  it("tells the app the phone's settings, and keeps those the app changes", async () => {
    const page = (open = running(() => Promise.resolve(booted()), undefined, undefined, {
      hideBalances: true,
    }))
    await page.settled()
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: true })
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: false }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: false })
    expect(page.written).toEqual([{ hideBalances: false }])
  })

  it("keeps the settings the app changes while the phone cannot store them", async () => {
    const page = (open = running(
      () => Promise.resolve(booted()),
      undefined,
      undefined,
      undefined,
      true,
    ))
    await page.settled()
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: true }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: true })
    expect(page.written).toEqual([])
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
      openedAt: Date.now(),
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

  /** Each step a sign-in posted, once per step. */
  const stepsOf = (states: EngineState[]) =>
    states
      .flatMap((state) => (state.signIn ? [state.signIn.step] : []))
      .filter((step, i, steps) => step !== steps[i - 1])

  it("posts where a sign-in asked during the boot stands, until its account opens", async () => {
    vi.useFakeTimers()
    let boot!: (wallet: BootedWallet) => void
    let opens!: (held: OpenedAccount) => void
    const page = (open = running(() => new Promise((resolve) => (boot = resolve))))
    const reply = page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toMatchObject({
      wallet: "loading",
      signIn: { step: "waiting", since: Date.now() },
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const finding = Date.now()
    boot(
      booted({
        find: () =>
          Promise.resolve({
            stale: false,
            open: () => new Promise((resolve) => (opens = resolve)),
          }),
      }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toMatchObject({ signIn: { step: "opening", since: finding } })
    await vi.advanceTimersByTimeAsync(3_000)
    opens(account({ tag: "ada" }))
    expect(await reply).toEqual({ ok: true, value: { address: ADDRESS, tag: "ada" } })
    expect(stepsOf(page.states)).toEqual(["waiting", "finding", "opening"])
    expect(page.states.at(-1)).not.toHaveProperty("signIn")
    expect(page.states.at(-1)?.account).toMatchObject({ tag: "ada", openedAt: finding + 3_000 })
  })

  it("posts the clearing of another account's data, and no step once a sign-in fails", async () => {
    const page = (open = running(staleThenFresh()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
    expect(stepsOf(page.states)).toEqual(["finding", "clearing", "opening"])
    page.stop()
    page.engine.close()

    const refused = (open = running(() =>
      Promise.resolve(booted({ find: () => Promise.reject(new NoWalletForPasskeyError()) })),
    ))
    await refused.settled()
    expect(await refused.request("signIn", SIGN_IN)).toMatchObject({ ok: false })
    expect(stepsOf(refused.states)).toEqual(["finding"])
    expect(refused.states.at(-1)).not.toHaveProperty("signIn")
  })

  it("says when a sign-in could not reach the network", async () => {
    const timedOut = new WalletError("timeout", "getNodeInfo timed out after 30000ms")
    const page = (open = running(() =>
      Promise.resolve(booted({ find: () => Promise.reject(timedOut) })),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: { code: "timeout", detail: expect.any(String), unreachable: true },
    })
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
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    const sends = [
      { ...SENT, included },
      { ...SENT, included: MINED },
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
    include("mined")
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("refuses a second payment while the first one proves", async () => {
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    const send = async () => {
      await taken
      return { ...SENT, included: MINED }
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
      () => Promise.resolve({ ...SENT, included: MINED }),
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
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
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
    include("mined")
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
  })

  it("posts a payment's block only with the balance read after it", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    let reads = 0
    const held = account(
      { send: () => Promise.resolve({ ...SENT, included }) },
      {
        // The read after the block takes a second to land.
        read: () =>
          ++reads === 1
            ? Promise.resolve(ATOMIC)
            : new Promise((resolve) => setTimeout(() => resolve(7n), 1_000)),
      },
    )
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    include("mined")
    await vi.advanceTimersByTimeAsync(2_000)
    const settled = page.states.filter((state) => state.account?.payment?.step === "settled")
    expect(settled).not.toEqual([])
    expect(settled.map((state) => state.account?.balance?.atomic)).not.toContain(ATOMIC.toString())
  })

  it("posts a payment's block when the balance after it cannot be read", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    let reads = 0
    const held = account(
      { send: () => Promise.resolve({ ...SENT, included }) },
      { read: () => (++reads === 1 ? Promise.resolve(ATOMIC) : new Promise(() => {})) },
    )
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    include("mined")
    await vi.advanceTimersByTimeAsync(15_000)
    expect(page.states.at(-1)?.account?.payment?.step).toBe("settled")
  })

  it("lists the transfer a payment made once it is in a block, ahead of the scan's cadence", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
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
    include("mined")
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [sent], complete: true })
  })

  it("sweeps the links once the deposits are replayed, and again once a payment is in a block", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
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
    include("mined")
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

describe("engine payment stage", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  type Page = ReturnType<typeof running>
  /** A step the test lets the fake account pass. */
  const gate = () => {
    let pass!: () => void
    return { passed: new Promise<void>((resolve) => (pass = resolve)), pass: () => pass() }
  }
  const slice = (page: Page) => page.states.at(-1)?.account?.payment
  /** Each step the app heard, in order. */
  const steps = (page: Page) =>
    page.states
      .map((state) => state.account?.payment?.step)
      .filter((step, i, all) => step !== undefined && step !== all[i - 1])

  it("posts a send's steps, from the request to its block", async () => {
    let page!: Page
    const [signed, proved, taken] = [gate(), gate(), gate()]
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    // The account's signer and the app's prover, as the page wires them.
    const held = account({
      send: async () => {
        page.payment.hear({ kind: "asked" })
        await signed.passed
        page.payment.hear({ kind: "signed" })
        await proved.passed
        page.payment.hear({ kind: "proved" })
        await taken.passed
        return { ...SENT, included }
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", PAYMENT)
    const about = { kind: "send", amount: "5", tag: "bob", since: expect.any(Number) }
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "passkey" }))
    signed.pass()
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "proving" }))
    proved.pass()
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "sending" }))
    taken.pass()
    expect(await reply).toEqual({ ok: true, value: SENT })
    expect(slice(page)).toEqual({ ...about, step: "sent", txHash: SENT.txHash })
    include("mined")
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({
        ...about,
        step: "settled",
        txHash: SENT.txHash,
        inBlock: true,
      }),
    )
    expect(steps(page)).toEqual(["preparing", "passkey", "proving", "sending", "sent", "settled"])
  })

  it("posts a paylink's steps, with no payee", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual({
      ok: true,
      value: PAYLINK,
    })
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({
        kind: "createPaylink",
        amount: "5",
        step: "settled",
        since: expect.any(Number),
        txHash: PAYLINK.txHash,
        inBlock: true,
      }),
    )
  })

  it("names a send's payee in its registered form, however the request typed it", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", JSON.stringify({ amount: "5", tag: " @Bob " }))
    expect(slice(page)?.tag).toBe("bob")
  })

  it.each([
    { name: "in a block", inclusion: "mined", ends: { step: "settled", inBlock: true } },
    {
      name: "dropped",
      inclusion: "dropped",
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.any(String) },
      },
    },
    // In a block, but it changed nothing: never Sent.
    {
      name: "reverted",
      inclusion: "reverted",
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.stringContaining("reverted") },
      },
    },
  ] as const)(
    "posts a transaction $name, and takes the next payment",
    async ({ inclusion, ends }) => {
      let include!: (inclusion: Inclusion) => void
      const sends = [
        { ...SENT, included: new Promise<Inclusion>((resolve) => (include = resolve)) },
        { ...SENT, included: MINED },
      ]
      const page = (open = running(
        holding(account({ send: () => Promise.resolve(sends.shift()!) })),
      ))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      await page.request("send", PAYMENT)
      include(inclusion)
      await vi.waitFor(() =>
        expect(slice(page)).toEqual({
          kind: "send",
          amount: "5",
          tag: "bob",
          since: expect.any(Number),
          txHash: SENT.txHash,
          ...ends,
        }),
      )
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    },
  )

  /** A send the page gives up on after five minutes, whose watch `end` ends. */
  const givenUp = (chain: Parameters<typeof account>[1] = {}) => {
    let end!: (ending: Ending) => void
    const ended = new Promise<Ending>((resolve) => (end = resolve))
    const sends = [
      { ...SENT, included: Promise.resolve<Inclusion>("unknown") },
      { ...SENT, included: MINED },
    ]
    const held = account(
      {
        send: () => Promise.resolve(sends.shift()!),
        watch: (txHash) => (txHash === SENT.txHash ? ended : new Promise(() => {})),
      },
      chain,
    )
    return { held, end }
  }
  const about = {
    kind: "send",
    amount: "5",
    tag: "bob",
    since: expect.any(Number),
    txHash: SENT.txHash,
  }

  it("refuses a second payment while it watches a transaction it gave up on", async () => {
    const { held, end } = givenUp()
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", PAYMENT)
    // Wallet hears that no block has it yet, and the page still takes no payment.
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: false }),
    )
    expect(await page.request("send", PAYMENT)).toEqual({
      ok: false,
      failure: { code: "operation.running" },
    })
    end("mined")
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("posts a transaction it gave up on once it is in a block, with the balance after it", async () => {
    vi.useFakeTimers()
    let reads = 0
    const { held, end } = givenUp({
      // The read after the block takes a second to land.
      read: () =>
        ++reads === 1
          ? Promise.resolve(ATOMIC)
          : new Promise((resolve) => setTimeout(() => resolve(7n), 1_000)),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: false })
    end("mined")
    await vi.advanceTimersByTimeAsync(2_000)
    expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: true })
    const landed = page.states.filter((state) => {
      const payment = state.account?.payment
      return payment?.step === "settled" && payment.inBlock
    })
    expect(landed.map((state) => state.account?.balance?.atomic)).not.toContain(ATOMIC.toString())
  })

  it.each([
    { ending: "dropped", detail: "dropped" },
    { ending: "reverted", detail: "reverted" },
  ] as const)(
    "fails a transaction it gave up on once it is $ending, and then takes the next payment",
    async ({ ending, detail }) => {
      const { held, end } = givenUp()
      const page = (open = running(holding(held)))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      await page.request("send", PAYMENT)
      await vi.waitFor(() => expect(slice(page)).toMatchObject({ step: "settled", inBlock: false }))
      end(ending)
      await vi.waitFor(() =>
        expect(slice(page)).toEqual({
          ...about,
          step: "failed",
          during: "sent",
          failure: { code: "tx.failed", detail: expect.stringContaining(detail) },
        }),
      )
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    },
  )

  it.each([
    { name: "before the passkey", signs: false, code: "contact.unregistered", during: "preparing" },
    { name: "while it proves", signs: true, code: "tx.failed", during: "proving" },
  ] as const)("posts a payment that failed $name, and the step it failed in", async (c) => {
    let page!: Page
    const held = account({
      send: async () => {
        if (c.signs) {
          page.payment.hear({ kind: "asked" })
          page.payment.hear({ kind: "signed" })
        }
        throw new WalletError(c.code)
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toEqual({ ok: false, failure: { code: c.code } })
    expect(slice(page)).toEqual({
      kind: "send",
      amount: "5",
      tag: "bob",
      step: "failed",
      since: expect.any(Number),
      during: c.during,
      failure: { code: c.code },
    })
  })

  it("leaves no payment once the passkey sheet closes", async () => {
    let page!: Page
    const held = account({
      send: async () => {
        page.payment.hear({ kind: "asked" })
        throw new WalletError("aborted", "the passkey sheet was closed")
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "aborted" },
    })
    expect(steps(page)).toEqual(["preparing", "passkey"])
    expect(slice(page)).toBeUndefined()
  })

  it("keeps the running payment when the page refuses a second one", async () => {
    const included = new Promise<Inclusion>(() => {})
    const page = (open = running(
      holding(account({ send: () => Promise.resolve({ ...SENT, included }) })),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", PAYMENT)
    const sent = slice(page)
    expect(await page.request("send", JSON.stringify({ amount: "9", tag: "cy" }))).toMatchObject({
      ok: false,
      failure: { code: "operation.running" },
    })
    expect(slice(page)).toEqual(sent)
  })
})

describe("engine lifecycle", () => {
  it("pauses the balance's poll while the app is in the background, and reads it once on return", async () => {
    vi.useFakeTimers()
    let reads = 0n
    const page = (open = running(holding(account({}, { read: async () => ++reads }))))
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
            [method]: () => taken.then(() => ({ ...value, included: MINED })),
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
