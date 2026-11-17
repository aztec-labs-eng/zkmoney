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

/** The tags the claim server drew. */
let draws = 0
beforeEach(() => {
  draws = 0
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url)
    if (pathname !== "/domain/draw") throw new Error(`no route ${pathname}`)
    draws++
    return Response.json({
      tag: "brisk-otter",
      nameHash: "0x01",
      grantToken: "grant-brisk-otter",
      expiresAt: 1,
    })
  })
})
afterEach(() => vi.unstubAllGlobals())

/**
 * One launch of the app's page: its sign-up over the wallet's store `store`, which outlives it.
 * Its account opens at once and claims with `answers`.
 */
function launch(store: Database, ...answers: (() => Promise<ClaimTagOutcome>)[]) {
  const asked: TagClaim[] = []
  const signup = openSignup({
    wallet: service("wallet", { from: [], retry: "manual" }, async () => ({
      names: NAMES,
      signupStore: store,
    })),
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
  return { signup, asked, state: () => signup.state.get() }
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
    { left: "while iOS made its passkey", claims: [] },
    { left: "after its claim failed", claims: [() => Promise.reject(HUNG_UP)] },
  ])("says a passkey may be left by a sign-up closed $left", async ({ claims }) => {
    const store = openDatabase(memoryBackend())
    const first = launch(store, ...claims)
    await first.signup.act({ action: "start" })
    await first.signup.act({ action: "keep" })
    if (claims.length === 0) void first.signup.creatingPasskey(() => new Promise(() => undefined))
    else {
      await first.signup.creatingPasskey(() => Promise.resolve())
      await expect(first.signup.act({ action: "create" })).rejects.toBe(HUNG_UP)
    }
    await closing(first, store)
    const next = launch(store, () => Promise.resolve(PENDING))
    await vi.waitFor(() =>
      expect(next.state()).toMatchObject({ unsaved: true, chosenTag: { tag: "brisk-otter" } }),
    )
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
        await signup.act({ action: "startOver" })
      },
    },
    { after: "a sign-in", end: async ({ signup }: ReturnType<typeof launch>) => signup.forget() },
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
})
