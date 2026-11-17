// The sign-up's claim of the chosen tag, once its account is open: the stages, the refusals and
// Activate account; and the sign-up the wallet's store keeps across the app's close.
import { createPace } from "@obsidion/core/cadence"
import { toFailure, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  memoryBackend,
  memoryStore,
  NameTakenError,
  openDatabase,
  queries,
  service,
  type ClaimTagOutcome,
  type Database,
} from "@obsidion/front-core"
import { markPasskeyWritten } from "@obsidion/passkey-web"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { TagClaim } from "../src/app/claim"
import { openSignup } from "../src/app/signup"

const ASKS = { standard: 5n, earned_tag: 1n }
const ACCOUNT = "0x00000000000000000000000000000000000000a1"
const PENDING: ClaimTagOutcome = { kind: "pending", oxideAccount: ACCOUNT, claim: {} as never }
const REGISTERED: ClaimTagOutcome = { kind: "custody", confirmed: true, oxideAccount: ACCOUNT }
const query = queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })
const NAMES = {
  config: { accountServiceUrl: "https://account-service.test" },
  chain: {
    oxideTuple: query<[], OxideEnvTuple>("oxideTuple", {
      load: async () => ({ ensDomain: "obsidion.eth" } as OxideEnvTuple),
    })(),
  },
}

/** The tags the claim server drew, and what its next draw waits for. */
let draws = 0
let held: Promise<void> | undefined
beforeEach(() => {
  draws = 0
  held = undefined
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url)
    if (pathname !== "/domain/draw") throw new Error(`no route ${pathname}`)
    const tag = ["brisk-otter", "calm-heron"][draws++] ?? "calm-heron"
    await held
    return Response.json({ tag, nameHash: "0x01", grantToken: `grant-${tag}`, expiresAt: 1 })
  })
})
afterEach(() => vi.unstubAllGlobals())

/**
 * One launch of the app's page: its sign-up over the wallet's store `store`, which outlives it,
 * or over each of `store` in turn as the wallet boots again. Its account opens at once and claims
 * with `answers`.
 */
function launch(store: Database | Database[], ...answers: (() => Promise<ClaimTagOutcome>)[]) {
  const asked: TagClaim[] = []
  const stores = [store].flat()
  const wallet = service("wallet", { from: [], retry: "manual" }, async () => ({
    names: NAMES,
    signupStore: stores.length > 1 ? stores.shift()! : stores[0],
  }))
  const signup = openSignup({
    wallet,
    query,
    asks: ASKS,
    failureOf: (e) => toFailure(e),
    open: async () => undefined,
    async claim(claim, onStage) {
      asked.push(claim)
      onStage("claim")
      return answers.shift()!()
    },
  })
  signup.state.subscribe(() => undefined)
  return { signup, wallet, asked, state: () => signup.state.get() }
}

/** A sign-up with the drawn tag kept, whose account opens at once and claims with `answers`. */
async function kept(...answers: (() => Promise<ClaimTagOutcome>)[]) {
  const page = launch(openDatabase(memoryBackend()), ...answers)
  await page.signup.act({ action: "start" })
  await page.signup.act({ action: "keep" })
  return page
}

/** The page iOS ends once its writes land. */
async function closing(page: ReturnType<typeof launch>, store: Database) {
  page.signup.close()
  await store.write(async () => undefined)
}

const HUNG_UP = new Error("socket hang up")
const WRITTEN = markPasskeyWritten(new Error("the passkey's PRF was not read"))
const CLAIMED = { tag: "brisk-otter", route: "random", grantToken: "grant-brisk-otter", asks: ASKS }

describe("the sign-up's claim", () => {
  it("claims a drawn tag at the earned price with its grant, and is registered once it lands", async () => {
    const page = await kept(() => Promise.resolve(REGISTERED))
    await page.signup.act({ action: "create" })
    expect(page.asked).toEqual([
      { tag: "brisk-otter", route: "random", grantToken: "grant-brisk-otter", asks: ASKS },
    ])
    expect(page.state()).toMatchObject({ step: "registered", chosenTag: { tag: "brisk-otter" } })
  })

  it.each([
    { thrown: new NameTakenError("reserved", "brisk-otter"), refusal: "tagTaken" },
    { thrown: new WalletError("onboarding.alreadyClaimed"), refusal: "alreadyClaimed" },
    { thrown: new WalletError("onboarding.alreadyClaimedOther"), refusal: "alreadyClaimed" },
    { thrown: new WalletError("registration.claimConflict"), refusal: "claimFailed" },
    { thrown: new Error("socket hang up"), refusal: "claimFailed" },
  ])(
    "refuses with $refusal for $thrown.message, and claims again on Activate account",
    async ({ thrown, refusal }) => {
      const page = await kept(
        () => Promise.reject(thrown),
        () => Promise.resolve(PENDING),
      )
      await expect(page.signup.act({ action: "create" })).rejects.toBe(thrown)
      expect(page.state()).toMatchObject({ step: "created", refusal, failure: toFailure(thrown) })
      expect(page.state().stage).toBeUndefined()
      expect(await page.signup.act({ action: "claim" })).toBeNull()
      expect(page.state().step).toBe("claimed")
      expect(page.state()).not.toHaveProperty("refusal")
      expect(page.state()).not.toHaveProperty("failure")
    },
  )

  it("refuses Activate account before the account opens, while a claim runs, and once claimed", async () => {
    let land!: (outcome: ClaimTagOutcome) => void
    const page = await kept(() => new Promise((resolve) => (land = resolve)))
    await expect(page.signup.act({ action: "claim" })).rejects.toMatchObject({ code: "invariant" })
    const creating = page.signup.act({ action: "create" })
    await vi.waitFor(() => expect(page.state().stage).toBe("reserving"))
    await expect(page.signup.act({ action: "claim" })).rejects.toMatchObject({
      code: "operation.running",
    })
    land(PENDING)
    await creating
    await expect(page.signup.act({ action: "claim" })).rejects.toMatchObject({ code: "invariant" })
    expect(page.state().step).toBe("claimed")
  })
})

describe("the sign-up across the app's close", () => {
  it.each([
    { left: "a drawn tag", steps: ["start"], restored: { step: "drawn", drawnTag: "brisk-otter" } },
    {
      left: "a kept tag",
      steps: ["start", "keep"],
      restored: { step: "drawn", chosenTag: { tag: "brisk-otter", paid: false } },
    },
  ] as const)("puts back $left, whose claim spends the grant drawn with it", async (case_) => {
    const store = openDatabase(memoryBackend())
    const first = launch(store)
    for (const action of case_.steps) await first.signup.act({ action })
    await closing(first, store)
    const next = launch(store, () => Promise.resolve(PENDING))
    // Create Account at once draws nothing: the action waits for the kept sign-up.
    await next.signup.act({ action: "start" })
    expect(next.state()).toMatchObject(case_.restored)
    await next.signup.act({ action: "keep" })
    await next.signup.act({ action: "create" })
    expect(next.asked).toEqual([CLAIMED])
    expect(draws).toBe(1)
    expect(next.state()).not.toHaveProperty("unsaved")
  })

  it.each([
    {
      left: "while iOS made its passkey",
      close: async ({ signup }: ReturnType<typeof launch>) =>
        void signup.creatingPasskey(() => new Promise(() => undefined)),
    },
    {
      left: "after iOS wrote its passkey and failed",
      close: ({ signup }: ReturnType<typeof launch>) =>
        expect(signup.creatingPasskey(() => Promise.reject(WRITTEN))).rejects.toBe(WRITTEN),
    },
    {
      left: "after its claim failed",
      close: async ({ signup }: ReturnType<typeof launch>) => {
        await signup.creatingPasskey(() => Promise.resolve())
        await expect(signup.act({ action: "create" })).rejects.toBe(HUNG_UP)
      },
    },
  ])("says a passkey may be left by a sign-up closed $left", async ({ close }) => {
    const store = openDatabase(memoryBackend())
    const first = launch(store, () => Promise.reject(HUNG_UP))
    await first.signup.act({ action: "start" })
    await first.signup.act({ action: "keep" })
    await close(first)
    await closing(first, store)
    const left = { unsaved: true, chosenTag: { tag: "brisk-otter" } }
    const again = launch(store)
    await vi.waitFor(() => expect(again.state()).toMatchObject(left))
    // A launch that only showed it says it again.
    await closing(again, store)
    const next = launch(store, () => Promise.resolve(PENDING))
    await vi.waitFor(() => expect(next.state()).toMatchObject(left))
    // Another passkey's account claims the same tag with the same grant.
    await next.signup.act({ action: "create" })
    expect(next.asked).toEqual([CLAIMED])
    expect(next.state()).not.toHaveProperty("unsaved")
  })

  it.each([
    {
      after: "its claim is filed",
      end: async ({ signup }: ReturnType<typeof launch>) => {
        await signup.creatingPasskey(() => Promise.resolve())
        await signup.act({ action: "create" })
      },
    },
    {
      after: "Start over",
      end: async ({ signup }: ReturnType<typeof launch>) => {
        await signup.creatingPasskey(() => Promise.resolve())
        await signup.act({ action: "checkTag", tag: "own-tag" })
        await signup.act({ action: "startOver" })
      },
    },
    { after: "a sign-in", end: async ({ signup }: ReturnType<typeof launch>) => signup.end() },
  ])("keeps nothing after $after", async ({ end }) => {
    const store = openDatabase(memoryBackend())
    const first = launch(store, () => Promise.resolve(PENDING))
    await first.signup.act({ action: "start" })
    await first.signup.act({ action: "keep" })
    await end(first)
    await vi.waitFor(async () => expect(await store.range("")).toEqual([]))
    await closing(first, store)
    const next = launch(store)
    await next.signup.act({ action: "start" })
    expect(draws).toBe(2)
    expect(next.state().step).toBe("drawn")
    expect(next.state()).not.toHaveProperty("chosenTag")
    expect(next.state()).not.toHaveProperty("unsaved")
  })

  it("says nothing of a passkey iOS never wrote", async () => {
    const store = openDatabase(memoryBackend())
    const first = launch(store)
    await first.signup.act({ action: "start" })
    await first.signup.act({ action: "keep" })
    const cancelled = new Error("the person cancelled iOS's sheet")
    await expect(first.signup.creatingPasskey(() => Promise.reject(cancelled))).rejects.toBe(
      cancelled,
    )
    await closing(first, store)
    const next = launch(store)
    await next.signup.act({ action: "start" })
    expect(next.state()).toMatchObject({ chosenTag: { tag: "brisk-otter" } })
    expect(next.state()).not.toHaveProperty("unsaved")
  })

  it("commits each tag with its own grant, so a close after any write claims with the right one", async () => {
    const store = openDatabase(memoryBackend())
    let rows = new Map<string, string>()
    const committed: Map<string, string>[] = []
    store.onCommit((ops) => {
      rows = new Map(rows)
      for (const [key, value] of ops) {
        if (value === null) rows.delete(key)
        else rows.set(key, value)
      }
      committed.push(rows)
    })
    const first = launch(store)
    await first.signup.act({ action: "start" })
    await first.signup.act({ action: "shuffle" })
    await first.signup.act({ action: "keep" })
    await closing(first, store)
    expect(committed.length).toBeGreaterThan(1)
    for (const left of committed) {
      const kept = openDatabase(memoryBackend())
      await kept.write(async (w) => left.forEach((value, key) => w.put(key, value)))
      const next = launch(kept, () => Promise.resolve(PENDING))
      await next.signup.act({ action: "keep" })
      await next.signup.act({ action: "create" })
      const [{ tag, grantToken }] = next.asked
      expect(grantToken).toBe(`grant-${tag}`)
      next.signup.close()
    }
  })

  it("keeps nothing a draw returns after a sign-in ended the sign-up", async () => {
    const store = openDatabase(memoryBackend())
    let answer!: () => void
    held = new Promise((resolve) => (answer = resolve))
    const page = launch(store)
    const started = page.signup.act({ action: "start" })
    await vi.waitFor(() => expect(draws).toBe(1))
    page.signup.end()
    answer()
    await started
    await closing(page, store)
    expect(await store.range("")).toEqual([])
  })

  it("keeps the sign-up in the store a wipe of the page's data boots the wallet again over", async () => {
    const wiped = openDatabase(memoryBackend())
    const fresh = openDatabase(memoryBackend())
    const page = launch([wiped, fresh])
    await page.signup.act({ action: "start" })
    await page.signup.act({ action: "keep" })
    await page.signup.creatingPasskey(() => Promise.resolve())
    page.wallet.retry()
    await vi.waitFor(async () => expect(await fresh.range("")).toHaveLength(1))
    await closing(page, fresh)
    const next = launch(fresh)
    await next.signup.act({ action: "start" })
    expect(next.state()).toMatchObject({ unsaved: true, chosenTag: { tag: "brisk-otter" } })
  })
})
