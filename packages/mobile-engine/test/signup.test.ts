// The sign-up's claim of the chosen tag, once its account is open: the stages, the refusals and
// Activate account.
import { createPace } from "@obsidion/core/cadence"
import { toFailure, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  memoryStore,
  NameTakenError,
  queries,
  service,
  type ClaimTagOutcome,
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

beforeEach(() =>
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url)
    if (pathname !== "/domain/draw") throw new Error(`no route ${pathname}`)
    return Response.json({
      tag: "brisk-otter",
      nameHash: "0x01",
      grantToken: "grant-brisk-otter",
      expiresAt: 1,
    })
  }),
)
afterEach(() => vi.unstubAllGlobals())

/** A sign-up with the drawn tag kept, whose account opens at once and claims with `answers`. */
async function kept(...answers: (() => Promise<ClaimTagOutcome>)[]) {
  const asked: TagClaim[] = []
  const signup = openSignup({
    wallet: service("wallet", { from: [], retry: "manual" }, async () => ({ names: NAMES })),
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
  await signup.act({ action: "start" })
  await signup.act({ action: "keep" })
  return { signup, asked, state: () => signup.state.get() }
}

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
