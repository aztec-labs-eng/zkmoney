/** The invite read: the code and whether a referral is credited. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries, type QueryEntry } from "@obsidion/front-core/headless"
import {
  INVITE_POLL_MS,
  loadInvite,
  sessionInvite,
  type Invite,
} from "../../../src/flows/invite/loadInvite"
afterEach(() => vi.unstubAllGlobals())

const config = { accountServiceUrl: "https://account.test", accountServiceTestMode: false }

/** An account service answering the invite code and `credited` referrals. */
function service(credited: number) {
  const fetch = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    const body = path === "/domain/invite" ? { code: "k7q2m9x" } : { pending: 1, credited }
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetch)
  return fetch
}

/** A session over a page with `config`, whose auth holds `secretKey`. */
const session = (secretKey: Fr | undefined) =>
  ({
    page: { config, now: () => Date.now() },
    auth: { getSecretKey: async () => secretKey },
  } as never)
const unlocked = () => session(new Fr(123n))
const locked = () => session(undefined)

describe("loadInvite", () => {
  it("reads the code and a referral not yet credited", async () => {
    const fetch = service(0)
    await expect(loadInvite(unlocked())).resolves.toEqual({ code: "k7q2m9x", credited: false })
    const paths = fetch.mock.calls.map(([url]) => url.split("?")[0])
    expect(paths.sort()).toEqual([
      `${config.accountServiceUrl}/domain/invite`,
      `${config.accountServiceUrl}/domain/invite/status`,
    ])
  })

  it("reports a credited referral", async () => {
    service(1)
    await expect(loadInvite(unlocked())).resolves.toEqual({ code: "k7q2m9x", credited: true })
  })

  it("reads nothing while the wallet is locked", async () => {
    const fetch = service(1)
    await expect(loadInvite(locked())).resolves.toEqual({ credited: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})

/** An account service the test changes as it goes: its `credited` referrals, or down. */
function changingService() {
  const world = { credited: 0, down: false }
  const fetch = vi.fn(async (url: string) => {
    if (world.down) throw new Error("down")
    const path = new URL(url).pathname
    const body =
      path === "/domain/invite" ? { code: "k7q2m9x" } : { pending: 1, credited: world.credited }
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetch)
  return { world, fetch }
}

/** The session's invite, as a view that shows it subscribes. */
function shownInvite(): QueryEntry<Invite> {
  const query = queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  })
  const invite = sessionInvite(query, unlocked())
  invite.subscribe(() => {})
  return invite
}

describe("sessionInvite", () => {
  afterEach(() => vi.useRealTimers())

  it("reads the invite again every minute while shown, until a referral is credited", async () => {
    vi.useFakeTimers()
    const { world, fetch } = changingService()
    const invite = shownInvite()
    await vi.advanceTimersByTimeAsync(0)
    expect(invite.get()).toMatchObject({ value: { code: "k7q2m9x", credited: false } })
    world.credited = 1
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS)
    expect(invite.get()).toMatchObject({ value: { code: "k7q2m9x", credited: true } })
    const reads = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(5 * INVITE_POLL_MS)
    expect(fetch.mock.calls.length).toBe(reads)
  })

  it("keeps the invite it read when a later read fails", async () => {
    vi.useFakeTimers()
    const { world } = changingService()
    const invite = shownInvite()
    await vi.advanceTimersByTimeAsync(0)
    world.down = true
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS)
    expect(invite.get()).toMatchObject({
      status: "ready",
      value: { code: "k7q2m9x", credited: false },
      error: expect.anything(),
    })
  })
})
