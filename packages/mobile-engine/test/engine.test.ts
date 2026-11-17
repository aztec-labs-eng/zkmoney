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
import {
  NoWalletForPasskeyError,
  bytesToHex,
  encodeUserHandle,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TagClaim } from "../src/app/claim"
import { RetiredAccountError } from "../src/app/signIn"
import type {
  BootedWallet,
  Engine,
  EngineDeps,
  FoundAccount,
  OpenedAccount,
} from "../src/app/engine"
import type { DepositReplay, HeldAddressState } from "../src/app/sipa"
import type {
  ActivityItem,
  EngineActivity,
  EngineRegistration,
  PasskeyAssertion,
  SignupAction,
} from "../src/protocol"
import { X, Y, read, registration } from "./support/passkeyAnswers"
import {
  account,
  activity,
  ADDRESS,
  ASKS,
  ASSERTION,
  ATOMIC,
  BLOCK,
  booted,
  BROWSER,
  DAI,
  DAI_COIN,
  found,
  holding,
  named,
  NOBODY,
  NOTHING_YET,
  operations,
  PAYLINK,
  PENDING,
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
    const held = account({ name: named("ada"), sipa: sipa({ replay }) })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: true,
      value: { address: ADDRESS, tag: "ada" },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account).toEqual({
      address: ADDRESS,
      role: "sign-up",
      backupEligible: true,
      tag: "ada",
      balance: { ...DAI, ...SETTLED, complete: false },
      activity: NOTHING_YET,
      contacts: NOBODY,
    })
    replay.set({ stored: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
    // A deposit stored after the figure was read: the figure may lack it until a later read.
    replay.set({ stored: true, storedAt: Date.now() + 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: false })
    await vi.advanceTimersByTimeAsync(1)
    await held.balance.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()).toEqual({ ...DAI, ...SETTLED, complete: true })
  })

  it("says which of the account's passkeys signed in", async () => {
    const page = (open = running(holding(account({ role: "backup", backupEligible: false }))))
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account).toMatchObject({ role: "backup", backupEligible: false })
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

  it("publishes the account's registration, names the account once its identity does, and runs its check", async () => {
    const registering = memoryStore<EngineRegistration | undefined>(undefined)
    const name = memoryStore<string | undefined>(undefined)
    let scans = 0
    let runs = 0
    const entry = task("registrationEntry", {
      needs: {},
      every: 60_000,
      run: async () => void runs++,
    })
    const scan = task("sipaScan", { needs: {}, every: 60_000, run: async () => void scans++ })
    const held = account({
      name: name.readonly,
      sipa: sipa({ tasks: [scan], scan }),
      registration: {
        tasks: [entry],
        state: registering.readonly,
        act: async (_action, wake) => (await wake(entry), null),
      },
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const pending = { tag: "ada", stage: "reserved", paused: false, settled: false } as const
    registering.set(pending)
    await vi.waitFor(() => expect(page.states.at(-1)?.registration).toEqual(pending))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
    // A settled registration names the account once its identity, which its payments read, does.
    registering.set({ ...pending, stage: "received", settled: true })
    await vi.waitFor(() => expect(page.states.at(-1)?.registration?.settled).toBe(true))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
    name.set("ada")
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.tag).toBe("ada"))
    await vi.waitFor(() => expect(runs).toBe(1))
    await vi.waitFor(() => expect(scans).toBe(1))
    expect(await page.request("registrationAction", '{"action":"checkAgain"}')).toEqual({
      ok: true,
      value: null,
    })
    // The check scans the account's deposits again before it reads the address.
    expect(scans).toBe(2)
    expect(runs).toBe(2)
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

  it("replies that an account on a retired rollup is the web wallet's, and opens none", async () => {
    const answers = [
      () =>
        Promise.reject(
          new RetiredAccountError({ account: `0x${"ab".repeat(20)}`, rollupVersion: "5" }),
        ),
      () => Promise.resolve(found()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => answers.shift()!() }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: { retired: true } })
    expect(page.states.at(-1)?.account).toBeUndefined()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: true,
      value: { address: ADDRESS },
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

  it("opens a sign-up that never paid once the tag the ledger holds is claimed again", async () => {
    const claims: unknown[] = []
    const outcomes = [
      () => Promise.reject(new WalletError("registration.claimConflict")),
      () => Promise.resolve({ ...PENDING, claim: {} as never }),
    ]
    const held = account({
      reserved: "ada",
      claim: async (claim) => (claims.push(claim), outcomes.shift()!()),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "registration.claimConflict" },
    })
    expect(page.states.at(-1)?.account).toBeUndefined()
    // The claim pends until a deposit registers the tag, so the account opens with no name yet.
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: { address: ADDRESS } })
    expect(claims).toEqual([
      { tag: "ada", asks: ASKS },
      { tag: "ada", asks: ASKS },
    ])
    expect(page.states.at(-1)?.account).toEqual(expect.objectContaining({ address: ADDRESS }))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
  })

  it("keeps a passkey's first answer through the PXE it empties for the account", async () => {
    const earliers: unknown[] = []
    const lookup = (stale: boolean) => (_: PasskeyAssertion, earlier?: PasskeyAssertion) => {
      earliers.push(earlier)
      return earlier
        ? Promise.resolve(found(account(), stale))
        : Promise.reject(new WalletError("account.unlockWithPasskey"))
    }
    const boots = [lookup(true), lookup(false)]
    const page = (open = running(() => Promise.resolve(booted({ find: boots.shift()! }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "account.unlockWithPasskey" },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(earliers).toEqual([undefined, ASSERTION, ASSERTION])
  })

  it("claims no reserved tag for a sign-in that lands after the engine closed", async () => {
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(() => Promise.resolve(booted({ find: () => Promise.resolve(opening) })))
    const reply = page.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(land).toBeDefined())
    page.stop()
    page.engine.close()
    let claims = 0
    land(
      account({
        reserved: "ada",
        claim: async () => (claims++, { ...PENDING, claim: {} as never }),
      }),
    )
    expect(await reply).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(claims).toBe(0)
  })

  it("drops the sign-up the wallet's store kept once an account signs in", async () => {
    const signupStore = openDatabase(memoryBackend())
    // An earlier launch's sign-up, whose passkey may have been made.
    await signupStore.write(async (w) => w.put("stash", JSON.stringify({ passkeyMade: "true" })))
    const page = (open = running(() => Promise.resolve(booted({ signupStore }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    await vi.waitFor(async () => expect(await signupStore.range("")).toEqual([]))
  })

  /** A wallet whose PXE holds another account, then the wallet booted after it. */
  const staleThenFresh = () => {
    const boots = [
      () => Promise.resolve(booted({ find: () => Promise.resolve(found(account(), true)) })),
      holding(account({ name: named("fresh") })),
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

describe("engine sign-in's tag", () => {
  const mismatch = () => new WalletError("onboarding.tagMismatch")
  /** An account whose passkey carries none of its tags: it opens as `opens` under "bob" alone. */
  const unnamed = (opens: () => FoundAccount = () => found(account({ name: named("bob") }))) =>
    ({
      stale: false,
      withTag: (tag) => {
        if (tag !== "bob") throw mismatch()
        return opens()
      },
      open: () => Promise.reject(new Error("an account opened with no tag")),
    } satisfies FoundAccount)
  const confirm = (tag: string) => JSON.stringify({ action: "confirmTag", tag })
  const CANCEL = JSON.stringify({ action: "cancel" })

  it("asks for the tag, refuses another, and opens the account under it with no second answer", async () => {
    const signupStore = openDatabase(memoryBackend())
    await signupStore.write(async (w) => w.put("stash", JSON.stringify({ passkeyMade: "true" })))
    let finds = 0
    const page = (open = running(() =>
      Promise.resolve(booted({ signupStore, find: async () => (finds++, unnamed()) })),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: { needsTag: true } })
    expect(page.states.at(-1)).toMatchObject({ signIn: { step: "needsTag", confirming: false } })
    expect(page.states.at(-1)?.account).toBeUndefined()

    expect(await page.request("signInAction", confirm("carol"))).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toEqual({
      step: "needsTag",
      confirming: false,
      refusal: "tagMismatch",
    })

    expect(await page.request("signInAction", confirm("bob"))).toEqual({ ok: true, value: null })
    const after = page.states.at(-1)
    expect(after?.account).toMatchObject({ address: ADDRESS, tag: "bob" })
    expect(after?.signIn).toBeUndefined()
    expect(finds).toBe(1)
    // The sign-in ends the sign-up, as one the passkey named does.
    await vi.waitFor(async () => expect(await signupStore.range("")).toEqual([]))
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("keeps the account through a failed open, and lets another try open it", async () => {
    const opens = [
      () => Promise.reject(new WalletError("wallet.notReady")),
      () => Promise.resolve(account({ name: named("bob") })),
    ]
    const page = (open = running(() =>
      Promise.resolve(
        booted({ find: async () => unnamed(() => ({ stale: false, open: opens.shift()! })) }),
      ),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signInAction", confirm("bob"))).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toMatchObject({
      step: "needsTag",
      confirming: false,
      failure: { code: "wallet.notReady" },
    })
    expect(page.states.at(-1)?.account).toBeUndefined()
    await page.request("signInAction", confirm("bob"))
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(page.states.at(-1)?.account).toMatchObject({ address: ADDRESS, tag: "bob" })
  })

  it("refuses another tag while one opens the account", async () => {
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = (open = running(() =>
      Promise.resolve(booted({ find: async () => unnamed(() => opening) })),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const first = page.request("signInAction", confirm("bob"))
    await vi.waitFor(() => expect(land).toBeDefined())
    expect(page.states.at(-1)?.signIn).toEqual({ step: "needsTag", confirming: true })
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    land(account({ name: named("bob") }))
    expect(await first).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.account).toMatchObject({ tag: "bob" })
  })

  it("drops the account once the app makes a passkey, which it then signs with", async () => {
    const page = (open = running(() => Promise.resolve(booted({ find: async () => unnamed() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const recording = JSON.stringify({
      userHandle: bytesToHex(encodeUserHandle("ada")),
      created: registration(),
      read,
    })
    expect(await page.request("createPasskeyFromRecord", recording)).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("keeps no account waiting once the engine closed", async () => {
    let lookUp!: (found: FoundAccount) => void
    const late = running(() =>
      Promise.resolve(booted({ find: () => new Promise((done) => (lookUp = done)) })),
    )
    const looking = late.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(lookUp).toBeDefined())
    late.engine.close()
    lookUp(unnamed())
    expect(await looking).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(late.engine.state.get().signIn).toBeUndefined()
    late.stop()

    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(() =>
      Promise.resolve(booted({ find: async () => unnamed(() => opening) })),
    )
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const confirming = page.request("signInAction", confirm("bob"))
    await vi.waitFor(() => expect(land).toBeDefined())
    page.engine.close()
    land(account({ name: named("bob") }))
    expect(await confirming).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(page.engine.state.get().signIn).toBeUndefined()
    page.stop()
  })

  it("drops the account on cancel, and on another sign-in, even one that fails", async () => {
    const finds: (() => Promise<FoundAccount>)[] = [
      async () => unnamed(),
      async () => unnamed(),
      () => Promise.reject(new NoWalletForPasskeyError()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => finds.shift()!() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signInAction", CANCEL)).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })

    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.signIn).toBeDefined()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: false })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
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
    {
      method: "registrationAction",
      params: '{"action":"checkAgain"}',
      boot: ready,
      reply: unknown,
    },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("engine sign-up", () => {
  /** The claim server: it holds each draw until the test answers it, and says `status` of every tag. */
  function claimServer() {
    const draws: ((answer: Response) => void)[] = []
    const server = { status: "available", pending: () => draws.length }
    vi.stubGlobal("fetch", (url: string) => {
      const { pathname } = new URL(url)
      if (pathname === "/domain/draw") return new Promise<Response>((answer) => draws.push(answer))
      if (pathname === "/domain/available")
        return Promise.resolve(Response.json({ status: server.status }))
      return Promise.reject(new Error(`no route ${pathname}`))
    })
    return Object.assign(server, {
      /** Answers the next draw with `tag`, or fails it when there is none. */
      async draw(tag?: string) {
        await vi.waitFor(() => expect(draws.length).toBeGreaterThan(0))
        draws.shift()!(
          tag
            ? Response.json({ tag, nameHash: "0x01", grantToken: `grant-${tag}`, expiresAt: 1 })
            : Response.json({ error: "down" }, { status: 503 }),
        )
      },
    })
  }
  afterEach(() => vi.unstubAllGlobals())

  const signingUp = (boot = () => Promise.resolve(booted()), over: Partial<EngineDeps> = {}) => {
    const page = (open = running(boot, undefined, undefined, over))
    const act = (action: SignupAction | object) =>
      page.request("signupAction", JSON.stringify(action))
    return { ...page, act, signup: () => page.states.at(-1)?.signup }
  }
  /** Create Account, answered with `tag`. */
  const drawn = async (
    page: ReturnType<typeof signingUp>,
    server = claimServer(),
    tag = "brisk-otter",
  ) => {
    const started = page.act({ action: "start" })
    await server.draw(tag)
    expect(await started).toEqual({ ok: true, value: null })
    return server
  }

  it("draws a tag on Create Account once the wallet has started", async () => {
    const server = claimServer()
    let boot!: (wallet: BootedWallet) => void
    const page = signingUp(() => new Promise((resolve) => (boot = resolve)))
    const started = page.act({ action: "start" })
    await vi.waitFor(() => expect(page.signup()).toMatchObject({ step: "landing", drawing: true }))
    boot(booted())
    await server.draw("brisk-otter")
    expect(await started).toEqual({ ok: true, value: null })
    expect(page.signup()).toMatchObject({ step: "drawn", drawing: false, drawnTag: "brisk-otter" })
  })

  it("keeps the drawn tag, shuffles it for another, and starts over", async () => {
    const page = signingUp()
    const server = await drawn(page)
    await page.act({ action: "keep" })
    expect(page.signup()?.chosenTag).toEqual({ tag: "brisk-otter", paid: false })
    const shuffled = page.act({ action: "shuffle" })
    await server.draw("calm-heron")
    await shuffled
    expect(page.signup()).toMatchObject({ step: "drawn", drawnTag: "calm-heron" })
    expect(page.signup()?.chosenTag).toBeUndefined()
    await page.act({ action: "startOver" })
    expect(page.signup()).toMatchObject({ step: "landing", drawing: false })
    expect(page.signup()?.drawnTag).toBeUndefined()
  })

  it("keeps the drawn tag when a shuffle fails, and says why until the next action", async () => {
    const page = signingUp()
    const server = await drawn(page)
    const shuffled = page.act({ action: "shuffle" })
    await server.draw()
    expect(await shuffled).toEqual({ ok: true, value: null })
    expect(page.signup()).toMatchObject({
      step: "drawn",
      drawing: false,
      drawnTag: "brisk-otter",
      failure: { code: "unknown" },
    })
    await page.act({ action: "keep" })
    expect(page.signup()?.failure).toBeUndefined()
  })

  it("drops what a draw returns once the person has started over", async () => {
    const server = claimServer()
    const page = signingUp()
    const started = page.act({ action: "start" })
    await vi.waitFor(() => expect(server.pending()).toBe(1))
    await page.act({ action: "startOver" })
    expect(await started).toEqual({ ok: true, value: null })
    await server.draw("brisk-otter")
    // Time for the late answer to land, which must change nothing.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(page.signup()).toMatchObject({ step: "landing", drawing: false })
    expect(page.signup()?.drawnTag).toBeUndefined()
  })

  it("checks the own tag as it is typed, and chooses it once it reads available", async () => {
    const page = signingUp()
    await drawn(page)
    await page.act({ action: "checkTag", tag: "ad-" })
    expect(page.signup()?.tagCheck).toEqual({
      typed: "ad-",
      breaks: "edgeHyphen",
      availability: "unknown",
      checking: false,
    })
    await page.act({ action: "checkTag", tag: "@Ada" })
    expect(page.signup()?.tagCheck).toEqual({
      typed: "ada",
      tag: "ada",
      availability: "unknown",
      checking: true,
    })
    await vi.waitFor(() =>
      expect(page.signup()?.tagCheck).toMatchObject({ availability: "available", checking: false }),
    )
    await page.act({ action: "chooseTag", tag: "ada" })
    expect(page.signup()?.chosenTag).toEqual({ tag: "ada", paid: true })
  })

  it("checks a tag typed before the wallet has started, once it has", async () => {
    claimServer()
    let boot!: (wallet: BootedWallet) => void
    const page = signingUp(() => new Promise((resolve) => (boot = resolve)))
    const checked = page.act({ action: "checkTag", tag: "ada" })
    // Past the check's debounce, which a probe before the boot would answer "unknown".
    await new Promise((resolve) => setTimeout(resolve, 500))
    boot(booted())
    expect(await checked).toEqual({ ok: true, value: null })
    await vi.waitFor(() =>
      expect(page.signup()?.tagCheck).toMatchObject({ availability: "available", checking: false }),
    )
  })

  it("refuses to choose a tag the claim server holds, or one other than the tag checked", async () => {
    const page = signingUp()
    const server = await drawn(page)
    server.status = "reserved"
    await page.act({ action: "checkTag", tag: "ada" })
    await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("reserved"))
    const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }
    expect(await page.act({ action: "chooseTag", tag: "ada" })).toEqual(refused)
    server.status = "available"
    await page.act({ action: "checkTag", tag: "bob" })
    await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("available"))
    expect(await page.act({ action: "chooseTag", tag: "ada" })).toEqual(refused)
    expect(page.signup()?.chosenTag).toBeUndefined()
  })

  it.each([{ action: "fly" }, { action: "checkTag", tag: 7 }, { action: "chooseTag" }])(
    "refuses %j, an action the bridge garbled",
    async (action) => {
      const page = signingUp()
      await page.settled()
      expect(await page.act(action)).toMatchObject({ ok: false, failure: { code: "invariant" } })
    },
  )

  describe("the passkey's account", () => {
    const made = (name: string) =>
      JSON.stringify({
        userHandle: bytesToHex(encodeUserHandle(name)),
        created: registration(),
        read,
      })
    const ok = { ok: true, value: null }
    const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }
    /** Picks `tag` as the own tag, which the claim server says is free. */
    const choose = async (page: ReturnType<typeof signingUp>, tag = "ada") => {
      await page.act({ action: "checkTag", tag })
      await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("available"))
      expect(await page.act({ action: "chooseTag", tag })).toEqual(ok)
    }

    it("opens under the chosen tag and claims it, with each stage on the way", async () => {
      claimServer()
      const asked: PasskeyCreation[] = []
      const claims: TagClaim[] = []
      const held = account()
      const claimed = account({
        claim: (claim, onStage) => (claims.push(claim), held.claim(claim, onStage)),
      })
      const page = signingUp(() =>
        Promise.resolve(
          booted({ create: (passkey) => (asked.push(passkey), Promise.resolve(found(claimed))) }),
        ),
      )
      await choose(page)
      expect(await page.request("createPasskeyFromRecord", made("ada"))).toEqual(ok)
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(page.signup()).toMatchObject({
        step: "claimed",
        chosenTag: { tag: "ada", paid: true },
      })
      expect(claims).toEqual([{ tag: "ada", route: "paid", asks: ASKS }])
      expect(page.signup()?.stage).toBeUndefined()
      expect(page.states.at(-1)?.account?.address).toBe(ADDRESS)
      expect(asked.map((passkey) => passkey.created.pubkey)).toEqual([new Uint8Array([...X, ...Y])])
      // The recording's creation gave no PRF, so iOS's second sheet read it.
      const stages = page.states.map((state) => state.signup?.stage)
      expect(stages.filter((stage, i) => stage && stage !== stages[i - 1])).toEqual([
        "passkey",
        "confirming",
        "account",
        "reserving",
        "settingUp",
      ])
    })

    it("keeps the passkey when its account fails to open, and opens it on another try", async () => {
      claimServer()
      const opens = [
        () => Promise.reject(new WalletError("wallet.notReady")),
        () => Promise.resolve(found()),
      ]
      const page = signingUp(() => Promise.resolve(booted({ create: () => opens.shift()!() })))
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "wallet.notReady" },
      })
      expect(page.signup()?.step).not.toBe("created")
      expect(page.signup()?.stage).toBeUndefined()
      expect(page.states.at(-1)?.account).toBeUndefined()
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(page.signup()?.step).toBe("claimed")
    })

    it("claims the tag again on Activate account once its claim failed", async () => {
      claimServer()
      const claims = [() => Promise.reject(new WalletError("registration.claimConflict"))]
      const held = account()
      const claiming = account({
        claim: (claim, onStage) => claims.shift()?.() ?? held.claim(claim, onStage),
      })
      const page = signingUp(() =>
        Promise.resolve(booted({ create: () => Promise.resolve(found(claiming)) })),
      )
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "registration.claimConflict" },
      })
      expect(page.signup()).toMatchObject({ step: "created", refusal: "claimFailed" })
      expect(await page.act({ action: "claim" })).toEqual(ok)
      expect(page.signup()?.step).toBe("claimed")
    })

    /** A page whose passkeys iOS makes only when the test lets each one finish. */
    const slowly = (boot?: () => Promise<BootedWallet>) => {
      const waiting: (() => void)[] = []
      const page = signingUp(boot, {
        createPasskey: (ceremony, name) =>
          new Promise((resolve, reject) =>
            waiting.push(() => void BROWSER.createPasskey(ceremony, name).then(resolve, reject)),
          ),
      })
      /** Lets the passkey that has waited longest finish. */
      const finish = async () => {
        await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
        waiting.shift()!()
      }
      return { ...page, finish }
    }
    const remade = (credentialId: string) =>
      JSON.stringify({
        userHandle: bytesToHex(encodeUserHandle("ada")),
        created: registration({ credentialId }),
        read: { ...read, credentialId },
      })

    it("refuses to open an account, or make another passkey, while iOS makes one", async () => {
      claimServer()
      const asked: string[] = []
      const page = slowly(() =>
        Promise.resolve(
          booted({
            create: (passkey) => (
              asked.push(passkey.created.credentialId), Promise.resolve(found())
            ),
          }),
        ),
      )
      await choose(page)
      const first = page.request("createPasskeyFromRecord", remade("first"))
      await page.finish()
      expect(await first).toEqual(ok)
      const second = page.request("createPasskeyFromRecord", remade("second"))
      const busy = { ok: false, failure: { code: "operation.running", detail: expect.any(String) } }
      // The held passkey must not open while the app may yet switch its signer to the next one.
      expect(await page.act({ action: "create" })).toEqual(busy)
      expect(await page.request("createPasskeyFromRecord", remade("third"))).toEqual(busy)
      await page.finish()
      expect(await second).toEqual(ok)
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(asked).toEqual(["second"])
    })

    it("fails a passkey iOS finished after a sign-in, so the app keeps that account's signer", async () => {
      claimServer()
      const page = slowly()
      await page.settled()
      const making = page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
      await page.finish()
      // iOS saved that passkey, so the app tells the person it exists.
      expect(await making).toEqual({
        ok: false,
        failure: { code: "invariant", detail: expect.any(String), passkeyWritten: true },
      })
    })

    it("refuses with no tag chosen, no passkey made, or a passkey made for another name", async () => {
      claimServer()
      const page = signingUp()
      await page.settled()
      expect(await page.act({ action: "create" })).toEqual(refused)
      await choose(page)
      expect(await page.act({ action: "create" })).toEqual(refused)
      await page.request("createPasskeyFromRecord", made("bob"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "onboarding.tagMismatch" },
      })
      expect(page.signup()?.refusal).toBe("passkeyMismatch")
      expect(page.states.at(-1)?.account).toBeUndefined()
    })

    it("refuses every other action, another passkey and a sign-in once it is open", async () => {
      claimServer()
      const page = signingUp()
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      await page.act({ action: "create" })
      expect(await page.act({ action: "start" })).toEqual(refused)
      expect(await page.act({ action: "create" })).toEqual(refused)
      expect(await page.act({ action: "claim" })).toEqual(refused)
      expect(await page.request("createPasskeyFromRecord", made("ada"))).toEqual(refused)
      expect(await page.request("signIn", SIGN_IN)).toEqual(refused)
      expect(page.signup()?.step).toBe("claimed")
    })
  })

  it("refuses every action once an account has signed in, and stops publishing the sign-up", async () => {
    const page = signingUp(holding(account()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(page.signup()).toBeUndefined()
    for (const action of ["start", "claim"])
      expect(await page.act({ action })).toMatchObject({
        ok: false,
        failure: { code: "invariant" },
      })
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

  it("refuses a passkey once an account has signed in, since the app signs with the new one", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPasskeyFromRecord", recording(ADA))).toEqual(refused)
  })
})
