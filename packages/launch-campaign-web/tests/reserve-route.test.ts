import { namehash } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { afterEach, describe, expect, it } from "vitest"
import { INVITE_COOKIE_NAME, INVITE_LINK_SOURCE_TYPE } from "../lib/invite/constants"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import {
  createTestBackend,
  fakeClaimServer,
  reserveViaProxy,
  signInWithSiwe,
  testSigner,
  TEST_ENS_DOMAIN,
  type ClaimServerReply,
  type ClaimServerRequest,
  type TestBackend,
} from "./helpers"

const CLAIM = { signature: `0x${"ab".repeat(65)}`, nonce: "1", deadline: "1790000000" }
const ENTITLEMENTS_TOKEN = "campaign-to-account-service"

type Replies = Partial<Record<"/domain/sign" | "/domain/entitlements", ClaimServerReply>>

let close: (() => void) | undefined
afterEach(() => close?.())

/** A backend fronting a claim server that answers `replies` (200 with a claim / `{created}` by
 * default), with the entitlement push configured unless `token` is empty. */
async function backendWithClaimServer(replies: Replies = {}, token = ENTITLEMENTS_TOKEN) {
  const { url, server, seen } = await fakeClaimServer((req: ClaimServerRequest) => {
    if (req.url === "/domain/sign") return replies["/domain/sign"] ?? { status: 200, body: CLAIM }
    if (req.url === "/domain/entitlements") {
      return replies["/domain/entitlements"] ?? { status: 200, body: { created: true } }
    }
    return { status: 404, body: { error: "not found" } }
  })
  close = () => server.close()
  const backend = await createTestBackend("http://localhost:3000", {
    campaign: { accountServiceUrl: url, entitlementsToken: token },
  })
  const signs = () => seen.filter((r) => r.url === "/domain/sign")
  const grants = () => seen.filter((r) => r.url === "/domain/entitlements")
  return { backend, seen, signs, grants }
}

/** An inviter with their general invite link's cookie for friends to arrive with. */
async function inviter(backend: TestBackend) {
  const signer = testSigner(generatePrivateKey())
  const jar = await signInWithSiwe(backend, signer)
  const res = await backend.handler(
    new Request(`${backend.baseURL}/api/invites/mine`, { headers: { cookie: jar.header() } }),
  )
  const { links } = (await res.json()) as { links: { sourceType: string; url: string }[] }
  const general = links.find((l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE)!
  const cookie = `${INVITE_COOKIE_NAME}=${general.url.split("/").pop()}`
  return { signer, cookie, sessionCookie: jar.header() }
}

/** A friend who signed in through the inviter's link, referral pending. */
async function invitedFriend(backend: TestBackend, cookie: string) {
  const signer = testSigner(generatePrivateKey())
  await signInWithSiwe(backend, signer, { extraCookies: cookie })
  return signer
}

const userRow = (backend: TestBackend, address: string) =>
  backend.db.database
    .prepare(
      `SELECT u.handle, u.reserved_at, u.reservation_ends_at, u.invite_count_general,
              u.entitlement_camp
       FROM "user" u JOIN "walletAddress" w ON w.user_id = u.id
       WHERE lower(w.address) = ?`,
    )
    .get(address.toLowerCase()) as {
    handle: string | null
    reserved_at: string | null
    reservation_ends_at: string | null
    invite_count_general: number
    entitlement_camp: string | null
  }

const counts = (backend: TestBackend) =>
  backend.db.database
    .prepare(
      `SELECT (SELECT count(*) FROM "invite_referral" WHERE reserved_at IS NOT NULL) AS credited,
              (SELECT count(*) FROM "invite_referral" WHERE reserved_at IS NULL) AS pending,
              (SELECT count(*) FROM "reward_action" WHERE type_id = 'invite-signup') AS rewards`,
    )
    .get() as { credited: number; pending: number; rewards: number }

describe("POST /api/registration/reserve", () => {
  it("a 200 binds the handle and credits the inviter; the third credit pushes the entitlement", async () => {
    const { backend, grants } = await backendWithClaimServer()
    const host = await inviter(backend)

    for (let n = 1; n <= FRIENDS_FOR_FREE_TAG; n++) {
      const friend = await invitedFriend(backend, host.cookie)
      const res = await reserveViaProxy(backend, friend, `friend${n}`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(CLAIM)
      expect(userRow(backend, friend.address)).toMatchObject({
        handle: `friend${n}`,
        reserved_at: expect.any(String),
        reservation_ends_at: expect.any(String),
      })
      expect(userRow(backend, host.signer.address).invite_count_general).toBe(n)
      expect(counts(backend)).toEqual({ credited: n, pending: 0, rewards: n })
      // The push happens inside the invitee's request, with the inviter nowhere near the campaign.
      expect(grants()).toHaveLength(n === FRIENDS_FOR_FREE_TAG ? 1 : 0)
    }

    const [grant] = grants()
    expect(grant.method).toBe("POST")
    expect(grant.headers.authorization).toBe(`Bearer ${ENTITLEMENTS_TOKEN}`)
    expect(grant.body).toEqual({ subject: host.signer.address.toLowerCase(), camp: "invites" })
    expect(userRow(backend, host.signer.address).entitlement_camp).toBe("invites")
  })

  it("stamps the reservation end from the claim server's hold when it reports one", async () => {
    const holdDeadline = Math.floor(Date.now() / 1000) + 3 * 86_400
    const { backend } = await backendWithClaimServer({
      "/domain/sign": { status: 200, body: { ...CLAIM, hold: { deadline: String(holdDeadline) } } },
    })
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)
    const res = await reserveViaProxy(backend, signer, "alice")
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ hold: { deadline: String(holdDeadline) } })
    const row = userRow(backend, signer.address)
    expect(new Date(row.reservation_ends_at!).getTime()).toBe(holdDeadline * 1000)
  })

  it("a refusal is relayed with nothing written, and the referral stays pending", async () => {
    const { backend, grants } = await backendWithClaimServer({
      "/domain/sign": {
        status: 409,
        body: { error: "reserved", reason: "name_reserved" },
        headers: { "retry-after": "5" },
      },
    })
    const host = await inviter(backend)
    const friend = await invitedFriend(backend, host.cookie)

    const res = await reserveViaProxy(backend, friend, "taken")
    expect(res.status).toBe(409)
    expect(res.headers.get("retry-after")).toBe("5")
    expect(await res.json()).toMatchObject({ reason: "name_reserved" })
    expect(userRow(backend, friend.address)).toMatchObject({
      handle: null,
      reserved_at: null,
      reservation_ends_at: null,
    })
    expect(userRow(backend, host.signer.address).invite_count_general).toBe(0)
    expect(counts(backend)).toEqual({ credited: 0, pending: 1, rewards: 0 })
    expect(grants()).toHaveLength(0)
  })

  it("a second 200 for the same invitee rebinds the handle but credits nothing more", async () => {
    const { backend } = await backendWithClaimServer()
    const host = await inviter(backend)
    const friend = await invitedFriend(backend, host.cookie)

    expect((await reserveViaProxy(backend, friend, "first")).status).toBe(200)
    expect((await reserveViaProxy(backend, friend, "first")).status).toBe(200)
    expect((await reserveViaProxy(backend, friend, "second")).status).toBe(200)
    expect(userRow(backend, friend.address).handle).toBe("second")
    expect(userRow(backend, host.signer.address).invite_count_general).toBe(1)
    expect(counts(backend)).toEqual({ credited: 1, pending: 0, rewards: 1 })
  })

  it("a 200 with no pending referral writes only the reservation columns", async () => {
    const { backend, grants } = await backendWithClaimServer()
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)

    expect((await reserveViaProxy(backend, signer, "loner")).status).toBe(200)
    expect(userRow(backend, signer.address)).toMatchObject({
      handle: "loner",
      reserved_at: expect.any(String),
      invite_count_general: 0,
    })
    expect(counts(backend)).toEqual({ credited: 0, pending: 0, rewards: 0 })
    expect(grants()).toHaveLength(0)
  })

  it("a 200 for a key no campaign user signed in with is relayed and records nothing", async () => {
    const { backend, signs } = await backendWithClaimServer()
    const stranger = testSigner(generatePrivateKey())
    const res = await reserveViaProxy(backend, stranger, "ghost")
    expect(res.status).toBe(200)
    expect(signs()).toHaveLength(1)
    const users = backend.db.database.prepare('SELECT count(*) AS n FROM "user"').get() as {
      n: number
    }
    expect(users.n).toBe(0)
  })

  it("refuses a handle the nameHash does not commit to before dialing the claim server", async () => {
    const { backend, signs } = await backendWithClaimServer()
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)

    const res = await reserveViaProxy(backend, signer, "alice", namehash(`bob.${TEST_ENS_DOMAIN}`))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("handle") })
    expect(signs()).toHaveLength(0)
    expect(userRow(backend, signer.address).handle).toBeNull()
  })

  it("keeps the credit when the entitlement push fails, and retries it on the inviter's next poll", async () => {
    const replies: Replies = {
      "/domain/entitlements": { status: 503, body: { error: "unavailable" } },
    }
    const { backend, grants } = await backendWithClaimServer(replies)
    const host = await inviter(backend)
    for (let n = 1; n <= FRIENDS_FOR_FREE_TAG; n++) {
      const friend = await invitedFriend(backend, host.cookie)
      expect((await reserveViaProxy(backend, friend, `friend${n}`)).status).toBe(200)
    }
    expect(grants()).toHaveLength(1)
    expect(userRow(backend, host.signer.address)).toMatchObject({
      invite_count_general: FRIENDS_FOR_FREE_TAG,
      entitlement_camp: null,
    })

    // The claim server is back; the inviter's own admission poll re-sends the grant.
    delete replies["/domain/entitlements"]
    const poll = await backend.handler(
      new Request(`${backend.baseURL}/api/admission`, { headers: { cookie: host.sessionCookie } }),
    )
    expect(await poll.json()).toEqual({
      status: "queued",
      queuePosition: 1,
      friendsReserved: FRIENDS_FOR_FREE_TAG,
    })
    expect(grants()).toHaveLength(2)
    expect(userRow(backend, host.signer.address).entitlement_camp).toBe("invites")
  })

  it("skips the entitlement push when no token is configured", async () => {
    const { backend, grants } = await backendWithClaimServer({}, "")
    const host = await inviter(backend)
    for (let n = 1; n <= FRIENDS_FOR_FREE_TAG; n++) {
      const friend = await invitedFriend(backend, host.cookie)
      expect((await reserveViaProxy(backend, friend, `friend${n}`)).status).toBe(200)
    }
    expect(grants()).toHaveLength(0)
    expect(userRow(backend, host.signer.address)).toMatchObject({
      invite_count_general: FRIENDS_FOR_FREE_TAG,
      entitlement_camp: null,
    })
  })
})
