import { namehash } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { afterEach, describe, expect, it } from "vitest"
import { INVITE_COOKIE_NAME, INVITE_LINK_SOURCE_TYPE } from "../lib/invite/constants"
import { RESERVATION_HOLD_DAYS } from "../lib/registration/constants"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import type { CampaignContext } from "../src/api/auth"
import { BOOTSTRAP_SIGNATURE_HEADER } from "../src/registration/accountServiceClient"
import {
  createTestBackend,
  fakeClaimServer,
  pickName,
  recoverViaProxy,
  reserveViaProxy,
  signInWithSiwe,
  testSigner,
  TEST_ENS_DOMAIN,
  type ClaimServerReply,
  type ClaimServerRequest,
  type TestBackend,
} from "./helpers"
import { claimResponse, HOLD_END_MS } from "./fixtures/claim"

const CLAIM = claimResponse()
const { hold: _, ...CLAIM_WITHOUT_HOLD } = CLAIM
const ENTITLEMENTS_TOKEN = "campaign-to-account-service"

type Route = "/domain/sign" | "/domain/entitlements" | "/domain/reservation"
type Replies = Partial<Record<Route, ClaimServerReply | "hang" | "truncate">>

let close: (() => void) | undefined
afterEach(() => close?.())

/**
 * A backend fronting a claim server that answers `replies`: by default a claim on sign, `{created}`
 * on the entitlement push, and on the reservation lookup what the real ledger would list for the
 * key: every name it saw a sign for, and among the issued ones those it answered with a claim.
 * The entitlement push is configured unless `token` is empty.
 */
async function backendWithClaimServer(
  replies: Replies = {},
  token = ENTITLEMENTS_TOKEN,
  campaign: Partial<CampaignContext> = {},
) {
  const issued = new Set<string>()
  const holdDeadline = Math.floor(Date.now() / 1000) + 5 * 86_400
  const { url, server, seen } = await fakeClaimServer((req: ClaimServerRequest) => {
    const reply = replies[req.url as Route]
    if (req.url === "/domain/sign") {
      const answer = reply ?? { status: 200, body: CLAIM }
      const { keyId, nameHash } = req.body as { keyId: string; nameHash: string }
      if (typeof answer === "object" && answer.status === 200) issued.add(`${keyId}:${nameHash}`)
      return answer
    }
    if (reply) return reply
    if (req.url === "/domain/entitlements") return { status: 200, body: { created: true } }
    if (req.url === "/domain/reservation") {
      const { keyId } = req.body as { keyId: string }
      const nameHashes = seen
        .filter((r) => r.url === "/domain/sign" && (r.body as { keyId: string }).keyId === keyId)
        .map((r) => (r.body as { nameHash: string }).nameHash)
      const issuedHolds = nameHashes
        .filter((h) => issued.has(`${keyId}:${h}`))
        .map((nameHash) => ({ nameHash, hold: { deadline: String(holdDeadline) } }))
      return { status: 200, body: { nameHashes, issued: issuedHolds } }
    }
    return { status: 404, body: { error: "not found" } }
  })
  close = () => {
    server.closeAllConnections()
    server.close()
  }
  const backend = await createTestBackend("http://localhost:3000", {
    campaign: { accountServiceUrl: url, entitlementsToken: token, ...campaign },
  })
  const signs = () => seen.filter((r) => r.url === "/domain/sign")
  const grants = () => seen.filter((r) => r.url === "/domain/entitlements")
  const lookups = () => seen.filter((r) => r.url === "/domain/reservation")
  return { backend, seen, signs, grants, lookups, holdDeadline }
}

/** Makes the next handle write on "user" fail, as a database outage during recording would. */
function failNextRecording(backend: TestBackend) {
  backend.db.database.exec(
    `CREATE TRIGGER fail_record BEFORE UPDATE OF "handle" ON "user"
     BEGIN SELECT raise(ABORT, 'recording failed'); END`,
  )
  return () => backend.db.database.exec("DROP TRIGGER fail_record")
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
              u.entitlement_camp, u.tag_earned_at, u.tag_earned_camp
       FROM "user" u JOIN "walletAddress" w ON w.user_id = u.id
       WHERE lower(w.address) = ?`,
    )
    .get(address.toLowerCase()) as {
    handle: string | null
    reserved_at: string | null
    reservation_ends_at: string | null
    invite_count_general: number
    entitlement_camp: string | null
    tag_earned_at: string | null
    tag_earned_camp: string | null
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
    expect(userRow(backend, host.signer.address)).toMatchObject({
      entitlement_camp: "invites",
      tag_earned_at: expect.any(String),
      tag_earned_camp: "invites",
    })
  })

  // Past the hold, or without one, the record runs a full hold from this reserve.
  it.each([
    ["the claim server's hold when it reports one", CLAIM, () => HOLD_END_MS],
    [
      "this reserve when the claim server reports none",
      CLAIM_WITHOUT_HOLD,
      (reservedAt: number) => reservedAt + RESERVATION_HOLD_DAYS * 86_400_000,
    ],
  ])("stamps the reservation end from %s", async (_, body, endsAt) => {
    const { backend } = await backendWithClaimServer({ "/domain/sign": { status: 200, body } })
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)
    const res = await reserveViaProxy(backend, signer, "alice")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(body)
    const row = userRow(backend, signer.address)
    expect(new Date(row.reservation_ends_at!).getTime()).toBe(
      endsAt(new Date(row.reserved_at!).getTime()),
    )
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
    // The milestone does not wait on account-service.
    expect(userRow(backend, host.signer.address)).toMatchObject({
      invite_count_general: FRIENDS_FOR_FREE_TAG,
      entitlement_camp: null,
      tag_earned_camp: "invites",
    })
    const earnedAt = userRow(backend, host.signer.address).tag_earned_at
    expect(earnedAt).toEqual(expect.any(String))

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
    // The poll leaves the milestone where it was first stamped.
    expect(userRow(backend, host.signer.address)).toMatchObject({
      entitlement_camp: "invites",
      tag_earned_at: earnedAt,
    })
  })

  it("relays the 200 with the credit kept when the entitlement push never answers", async () => {
    const { backend, grants } = await backendWithClaimServer(
      { "/domain/entitlements": "hang" },
      ENTITLEMENTS_TOKEN,
      { entitlementsTimeoutMs: 200 },
    )
    const host = await inviter(backend)
    for (let n = 1; n <= FRIENDS_FOR_FREE_TAG; n++) {
      const friend = await invitedFriend(backend, host.cookie)
      const started = Date.now()
      expect((await reserveViaProxy(backend, friend, `friend${n}`)).status).toBe(200)
      expect(Date.now() - started).toBeLessThan(3_000)
    }
    expect(grants()).toHaveLength(1)
    expect(counts(backend)).toEqual({
      credited: FRIENDS_FOR_FREE_TAG,
      pending: 0,
      rewards: FRIENDS_FOR_FREE_TAG,
    })
    // Unsynced, so the inviter's next poll pushes again.
    expect(userRow(backend, host.signer.address)).toMatchObject({
      invite_count_general: FRIENDS_FOR_FREE_TAG,
      entitlement_camp: null,
    })
  })

  it("relays the 200 with the credit kept when the entitlement push is cut off mid-body", async () => {
    const { backend, grants } = await backendWithClaimServer(
      { "/domain/entitlements": "truncate" },
      ENTITLEMENTS_TOKEN,
      { entitlementsTimeoutMs: 200 },
    )
    const host = await inviter(backend)
    for (let n = 1; n <= FRIENDS_FOR_FREE_TAG; n++) {
      const friend = await invitedFriend(backend, host.cookie)
      const started = Date.now()
      expect((await reserveViaProxy(backend, friend, `friend${n}`)).status).toBe(200)
      expect(Date.now() - started).toBeLessThan(3_000)
    }
    expect(grants()).toHaveLength(1)
    expect(userRow(backend, host.signer.address)).toMatchObject({
      invite_count_general: FRIENDS_FOR_FREE_TAG,
      entitlement_camp: null,
    })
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
      tag_earned_camp: "invites",
    })
  })
})

describe("POST /api/registration/reservation", () => {
  it("records a reservation the claim server holds when recording it on the 200 failed", async () => {
    const { backend, signs, lookups, holdDeadline } = await backendWithClaimServer()
    const host = await inviter(backend)
    const friend = testSigner(generatePrivateKey())
    const jar = await signInWithSiwe(backend, friend, { extraCookies: host.cookie })

    const restore = failNextRecording(backend)
    expect((await reserveViaProxy(backend, friend, "alice")).status).toBe(200)
    expect(userRow(backend, friend.address).handle).toBeNull()
    expect(counts(backend)).toEqual({ credited: 0, pending: 1, rewards: 0 })
    // The name-confirming write has nothing to confirm against.
    expect((await pickName(backend, jar.header(), "alice", friend.address)).status).toBe(409)
    restore()

    const recovered = await recoverViaProxy(backend, friend, "alice")
    expect(recovered.status).toBe(200)
    expect(await recovered.json()).toEqual({ handle: "alice" })
    // Restored from the ledger, with no second claim.
    expect(signs()).toHaveLength(1)
    expect(lookups()).toHaveLength(1)
    expect(lookups()[0].body).toEqual({
      keyId: friend.address.toLowerCase(),
      timestamp: expect.any(Number),
    })
    expect(lookups()[0].headers[BOOTSTRAP_SIGNATURE_HEADER]).toMatch(/^0x/)
    const row = userRow(backend, friend.address)
    expect(row).toMatchObject({ handle: "alice", reserved_at: expect.any(String) })
    // The claim server's hold end, not a fresh hold from the recovery.
    expect(new Date(row.reservation_ends_at!).getTime()).toBe(holdDeadline * 1000)
    expect(userRow(backend, host.signer.address).invite_count_general).toBe(1)
    expect(counts(backend)).toEqual({ credited: 1, pending: 0, rewards: 1 })
    expect((await pickName(backend, jar.header(), "alice", friend.address)).status).toBe(200)
  })

  it("binds nothing for a claim the claim server never issued", async () => {
    const replies: Replies = {
      "/domain/sign": { status: 503, body: { error: "claim ledger unavailable" } },
    }
    const { backend, lookups } = await backendWithClaimServer(replies)
    const host = await inviter(backend)
    const friend = await invitedFriend(backend, host.cookie)
    expect((await reserveViaProxy(backend, friend, "alice")).status).toBe(503)

    // The ledger lists the claim whose sign failed, but not as issued.
    const res = await recoverViaProxy(backend, friend, "alice")
    expect(res.status).toBe(409)
    expect(lookups()).toHaveLength(1)
    expect(userRow(backend, friend.address).handle).toBeNull()
    expect(userRow(backend, host.signer.address).invite_count_general).toBe(0)
    expect(counts(backend)).toEqual({ credited: 0, pending: 1, rewards: 0 })
  })

  it("binds nothing for a name the ledger does not hold for the key", async () => {
    const { backend } = await backendWithClaimServer()
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)
    expect((await reserveViaProxy(backend, signer, "alice")).status).toBe(200)

    const res = await recoverViaProxy(backend, signer, "bob")
    expect(res.status).toBe(409)
    expect(userRow(backend, signer.address).handle).toBe("alice")
  })

  it("relays the claim server's refusal of the lookup", async () => {
    const { backend } = await backendWithClaimServer({
      "/domain/reservation": { status: 401, body: { error: "stale credential" } },
    })
    const signer = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, signer)

    const res = await recoverViaProxy(backend, signer, "alice", 1)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: "stale credential" })
    expect(userRow(backend, signer.address).handle).toBeNull()
  })

  it("answers 404 for a key no campaign user signs in with", async () => {
    const ghost = namehash(`ghost.${TEST_ENS_DOMAIN}`)
    const { backend } = await backendWithClaimServer({
      "/domain/reservation": {
        status: 200,
        body: { nameHashes: [ghost], issued: [{ nameHash: ghost, hold: { deadline: "1" } }] },
      },
    })
    const stranger = testSigner(generatePrivateKey())
    expect((await recoverViaProxy(backend, stranger, "ghost")).status).toBe(404)
  })
})
