import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { generatePrivateKey } from "viem/accounts"
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_HEADER,
  INVITE_CODE_RE,
  INVITE_COOKIE_NAME,
  INVITE_LINK_SOURCE_TYPE,
  ogImageKey,
} from "../lib/invite/constants"
import middleware, { inviteDomainRewrite } from "../middleware"
import {
  attributeSignUp,
  ensureOgImageWithin,
  findInviteByHandle,
  generateInviteCode,
} from "../src/api/invites"
import { createOgImageService, type OgImageService } from "../src/api/og-image"
import { recordReservation } from "../src/api/reservations"
import {
  bindReservation,
  createTestBackend,
  pickName,
  signInWithSiwe,
  testSigner,
  type TestBackend,
} from "./helpers"

afterEach(() => vi.unstubAllGlobals())

interface LinkInfo {
  sourceType: string
  url: string
  ogImageUrl: string | null
  /** Derived from url (the API returns only sourceType/url/ogImageUrl); tests need the bare code. */
  code: string
}

async function myLinks(backend: TestBackend, cookie: string): Promise<LinkInfo[]> {
  const res = await backend.handler(
    new Request(`${backend.baseURL}/api/invites/mine`, { headers: { cookie } }),
  )
  expect(res.status).toBe(200)
  const { links } = (await res.json()) as { links: Omit<LinkInfo, "code">[] }
  return links.map((link) => ({ ...link, code: link.url.split("/").pop() ?? "" }))
}

/** Whether a card may still arrive. The route answers the card's address from the handle before
 * the bytes exist, so this flag, not the URL, is what says generation finished. */
async function cardStillGenerating(backend: TestBackend, cookie: string): Promise<boolean> {
  const res = await backend.handler(
    new Request(`${backend.baseURL}/api/invites/mine`, { headers: { cookie } }),
  )
  const { ogImagePending } = (await res.json()) as { ogImagePending?: boolean }
  return ogImagePending ?? true
}

/** Signs in a distinct campaign identity (a fresh key per call, like a different visitor) via
 * siwe, carrying `extraCookies` (the invite attribution cookie) on the sign-in request itself —
 * the sign-up hook reads it from there, the same way a browser's cookie jar would. */
async function signIn(backend: TestBackend, extraCookies?: string): Promise<string> {
  const jar = await signInWithSiwe(backend, testSigner(generatePrivateKey()), { extraCookies })
  return jar.header()
}

/** Signs in, reserves a name, then restates it via update-user — what the campaign's reserve flow
 * does once the claim server clears the name; a siwe sign-up alone carries no handle yet. */
async function signInAndPickName(
  backend: TestBackend,
  handle: string,
  extraCookies?: string,
): Promise<string> {
  const signer = testSigner(generatePrivateKey())
  const jar = await signInWithSiwe(backend, signer, { extraCookies })
  const cookie = jar.header()
  await bindReservation(backend, signer.address, handle)
  const res = await pickName(backend, cookie, handle, signer.address)
  expect(res.status).toBe(200)
  return cookie
}

interface UserRow {
  id: string
  handle: string | null
  referred_by_invite_code: string | null
  invite_count_general: number
  invite_count_share_on_x: number
}

const usersByCreation = (backend: TestBackend) =>
  backend.db.database
    .prepare(
      `SELECT id, handle, referred_by_invite_code, invite_count_general, invite_count_share_on_x
       FROM "user" ORDER BY created_at, id`,
    )
    .all() as unknown as UserRow[]

const referrals = (backend: TestBackend) =>
  backend.db.database
    .prepare('SELECT inviter_user_id, invited_user_id, reserved_at FROM "invite_referral"')
    .all() as { inviter_user_id: string; invited_user_id: string; reserved_at: string | null }[]

const rewards = (backend: TestBackend) =>
  backend.db.database
    .prepare('SELECT user_id, type_id, invited_user_id, invited_user_handle FROM "reward_action"')
    .all()

describe("generateInviteCode", () => {
  it("draws 7 chars from the 27-symbol alphabet, without obvious collisions", () => {
    expect(INVITE_CODE_ALPHABET).toHaveLength(27)
    const codes = new Set(Array.from({ length: 500 }, generateInviteCode))
    for (const code of codes) expect(code).toMatch(INVITE_CODE_RE)
    expect(codes.size).toBe(500)
  })
})

describe("GET /api/invites/mine", () => {
  it("creates one link per source type at sign-up and keeps them stable", async () => {
    const backend = await createTestBackend()
    const cookie = await signIn(backend)

    const links = await myLinks(backend, cookie)
    expect(links.map((l) => l.sourceType).sort()).toEqual([
      INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
      INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X,
    ])
    for (const link of links) {
      expect(link.code).toMatch(INVITE_CODE_RE)
      expect(link.url).toBe(`${backend.baseURL}/invite/${link.code}`)
      expect(link.ogImageUrl).toBeNull()
    }
    expect(new Set(links.map((l) => l.code)).size).toBe(2)

    expect(await myLinks(backend, cookie)).toEqual(links)
  })

  it("rejects without a session", async () => {
    const backend = await createTestBackend()
    const res = await backend.handler(new Request(`${backend.baseURL}/api/invites/mine`))
    expect(res.status).toBe(401)
  })
})

/** The attribution cookie a landing page set, or null when it redirected without one. */
const attributedCode = (res: Response): string | null =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.match(new RegExp(`^${INVITE_COOKIE_NAME}=([^;]+)`))?.[1] ?? null)
    .find((code) => code !== null) ?? null

describe("GET /invite/:code", () => {
  it("resolves @tag to the owner's general-invite link and still sets the coded cookie", async () => {
    const backend = await createTestBackend()
    const cookie = await signInAndPickName(backend, "honkgoose")
    const links = await myLinks(backend, cookie)
    const general = links.find((l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE)!

    for (const path of ["/invite/@HonkGoose", "/invite/%40honkgoose"]) {
      const res = await backend.handler(new Request(`${backend.baseURL}${path}`))
      expect(res.status, path).toBe(200)
      expect(attributedCode(res), path).toBe(general.code)
      const html = await res.text()
      expect(html).toContain(`?invite=${general.code}`)
    }
  })

  it("redirects an unknown tag, and a tag without its prefix, without tracking", async () => {
    const backend = await createTestBackend()
    await signInAndPickName(backend, "honkgoose")
    for (const path of ["/invite/@nobodyhere", "/invite/honkgoose", "/invite/@-honkgoose"]) {
      const res = await backend.handler(new Request(`${backend.baseURL}${path}`))
      expect(res.status, path).toBe(302)
      expect(attributedCode(res), path).toBeNull()
    }
    const count = backend.db.database
      .prepare('SELECT count(*) AS n FROM "invite_link_visit"')
      .get() as { n: number }
    expect(count.n).toBe(0)
  })

  it("resolves a tag that also spells a legacy code, with no such code minted", async () => {
    const backend = await createTestBackend()
    expect(INVITE_CODE_RE.test("chrs999")).toBe(true)
    const cookie = await signInAndPickName(backend, "chrs999")
    const general = (await myLinks(backend, cookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!
    expect(general.code).not.toBe("chrs999")

    const tagged = await backend.handler(new Request(`${backend.baseURL}/invite/@chrs999`))
    expect(tagged.status).toBe(200)
    expect(attributedCode(tagged)).toBe(general.code)

    // The coded form is a code lookup only: no such code, no attribution.
    const coded = await backend.handler(new Request(`${backend.baseURL}/invite/chrs999`))
    expect(coded.status).toBe(302)
    expect(attributedCode(coded)).toBeNull()
  })

  it("a tag and another user's code spelling the same word each credit their own owner", async () => {
    const backend = await createTestBackend()
    const tagOwnerCookie = await signInAndPickName(backend, "chrs999")
    const tagOwnerGeneral = (await myLinks(backend, tagOwnerCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!
    const codeOwnerCookie = await signIn(backend)
    await myLinks(backend, codeOwnerCookie)
    const [, codeOwner] = usersByCreation(backend)
    // A legacy link whose random code happens to spell the reserved tag.
    backend.db.database
      .prepare('UPDATE "invite_link" SET "code" = ? WHERE "user_id" = ? AND "source_type" = ?')
      .run("chrs999", codeOwner.id, INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE)

    const coded = await backend.handler(new Request(`${backend.baseURL}/invite/chrs999`))
    expect(coded.status).toBe(200)
    expect(attributedCode(coded)).toBe("chrs999")

    const tagged = await backend.handler(new Request(`${backend.baseURL}/invite/@chrs999`))
    expect(tagged.status).toBe(200)
    expect(attributedCode(tagged)).toBe(tagOwnerGeneral.code)
    expect(tagOwnerGeneral.code).not.toBe("chrs999")

    // A sign-up through each link lands on its own inviter.
    await signIn(backend, `${INVITE_COOKIE_NAME}=${attributedCode(coded)}`)
    await signIn(backend, `${INVITE_COOKIE_NAME}=${attributedCode(tagged)}`)
    const [tagOwner] = usersByCreation(backend)
    const inviters = referrals(backend).map((r) => r.inviter_user_id)
    expect(inviters.sort()).toEqual([tagOwner.id, codeOwner.id].sort())
  })

  it("tracks the visit, sets the attribution cookie, and serves the OG landing page", async () => {
    const backend = await createTestBackend()
    const cookie = await signIn(backend)
    const [link] = await myLinks(backend, cookie)

    const res = await backend.handler(
      new Request(`${backend.baseURL}/invite/${link.code}`, {
        headers: {
          "user-agent": "test-browser/1.0",
          "referer": "https://x.com/",
          "accept-language": "en-AU",
          "x-forwarded-for": "203.0.113.7, 10.0.0.1",
          "x-vercel-ip-country": "AU",
          "x-vercel-ip-city": "Sydney",
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")
    const setCookie = res.headers.getSetCookie().join("; ")
    expect(setCookie).toContain(`${INVITE_COOKIE_NAME}=${link.code}`)

    const html = await res.text()
    expect(html).toContain("og:title")
    expect(html).toContain(`?invite=${link.code}`)
    // No OG service configured: the static site card stands in for the per-link card.
    expect(html).toContain('property="og:image" content="http://localhost:3000/og.png"')
    expect(html).toContain('property="og:image:height" content="600"')
    expect(html).toContain(
      'property="og:image:alt" content="zk.money, your money is your business"',
    )

    const visits = backend.db.database
      .prepare(
        'SELECT ip, user_agent, referer, accept_language, country, city FROM "invite_link_visit"',
      )
      .all()
    expect(visits).toEqual([
      {
        ip: "203.0.113.7",
        user_agent: "test-browser/1.0",
        referer: "https://x.com/",
        accept_language: "en-AU",
        country: "AU",
        city: "Sydney",
      },
    ])
  })

  it("records one visit per visitor and day, however often the link is loaded", async () => {
    const backend = await createTestBackend()
    const cookie = await signIn(backend)
    const [link] = await myLinks(backend, cookie)
    const load = (ip: string) =>
      backend.handler(
        new Request(`${backend.baseURL}/invite/${link.code}`, {
          headers: { "user-agent": "test-browser/1.0", "x-forwarded-for": ip },
        }),
      )

    const ips = ["203.0.113.7", "203.0.113.7", "2001:db8:0:1::1", "2001:db8:0:1::2"]
    for (const ip of ips) expect((await load(ip)).status).toBe(200)
    const recorded = backend.db.database
      .prepare('SELECT ip FROM "invite_link_visit" ORDER BY visited_at')
      .all()
    expect(recorded).toEqual([{ ip: "203.0.113.7" }, { ip: "2001:db8:0:1::1" }])
  })

  it("serves a self-declared bot the page without recording a visit", async () => {
    const backend = await createTestBackend()
    const cookie = await signIn(backend)
    const [link] = await myLinks(backend, cookie)
    for (const userAgent of [
      "Twitterbot/1.0",
      "TelegramBot (like TwitterBot)",
      "Mozilla/5.0 (contract-watch-bot)",
      "facebookexternalhit/1.1",
    ]) {
      const res = await backend.handler(
        new Request(`${backend.baseURL}/invite/${link.code}`, {
          headers: { "user-agent": userAgent, "x-forwarded-for": "203.0.113.7" },
        }),
      )
      expect(res.status, userAgent).toBe(200)
      expect(await res.text(), userAgent).toContain("og:title")
    }
    const count = backend.db.database
      .prepare('SELECT count(*) AS n FROM "invite_link_visit"')
      .get() as { n: number }
    expect(count.n).toBe(0)
  })

  it("redirects unknown codes to the site without tracking", async () => {
    const backend = await createTestBackend()
    const res = await backend.handler(new Request(`${backend.baseURL}/invite/bcdfghk`))
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBe(backend.baseURL)
    const count = backend.db.database
      .prepare('SELECT count(*) AS n FROM "invite_link_visit"')
      .get() as { n: number }
    expect(count.n).toBe(0)
  })

  it("tracks CloudFront viewer location headers", async () => {
    const backend = await createTestBackend()
    const cookie = await signIn(backend)
    const [link] = await myLinks(backend, cookie)

    const res = await backend.handler(
      new Request(`${backend.baseURL}/invite/${link.code}`, {
        headers: {
          "cloudfront-viewer-country": "BR",
          "cloudfront-viewer-city": "S%C3%A3o%20Paulo",
          "x-vercel-ip-country": "spoofed",
          "x-vercel-ip-city": "spoofed",
        },
      }),
    )
    expect(res.status).toBe(200)

    const visit = backend.db.database.prepare('SELECT country, city FROM "invite_link_visit"').get()
    expect(visit).toEqual({ country: "BR", city: "São Paulo" })
  })

  it("keeps visitors on the parallel host the edge names, never on an unlisted one", async () => {
    const backend = await createTestBackend("http://localhost:3000", {
      campaign: { siteOrigins: ["https://launch-aws.example"] },
    })
    const cookie = await signIn(backend)
    const [link] = await myLinks(backend, cookie)
    const visit = (host: string, code = link.code) =>
      backend.handler(
        new Request(`${backend.baseURL}/invite/${code}`, {
          headers: { "x-forwarded-host": host },
          redirect: "manual",
        }),
      )

    const parallel = await visit("launch-aws.example")
    expect(parallel.status).toBe(200)
    expect(parallel.headers.getSetCookie().join("; ")).toContain("Secure")
    const html = await parallel.text()
    expect(html).toContain(`https://launch-aws.example/?invite=${link.code}`)
    expect(html).toContain('property="og:image" content="https://launch-aws.example/og.png"')

    const unknown = await visit("launch-aws.example", "zzzzzzz")
    expect(unknown.status).toBe(302)
    expect(unknown.headers.get("location")).toBe("https://launch-aws.example")

    const forged = await visit("evil.example")
    expect(await forged.text()).toContain(`http://localhost:3000/?invite=${link.code}`)
  })
})

describe("sign-up attribution", () => {
  it("records a pending referral from the invite cookie and credits nothing yet", async () => {
    const backend = await createTestBackend()
    const inviterCookie = await signIn(backend)
    const general = (await myLinks(backend, inviterCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!

    await signIn(backend, `${INVITE_COOKIE_NAME}=${general.code}`)

    const users = usersByCreation(backend)
    expect(users).toHaveLength(2)
    const [inviter, invited] = users
    expect(inviter.referred_by_invite_code).toBeNull()
    // A siwe sign-up carries no handle yet — the reserve proxy binds it on the claim server's 200.
    expect(invited.handle).toBeNull()
    expect(invited.referred_by_invite_code).toBe(general.code)

    // The referral is recorded, pending: nothing tallies until the invited user reserves a tag.
    expect(referrals(backend)).toEqual([
      { inviter_user_id: inviter.id, invited_user_id: invited.id, reserved_at: null },
    ])
    expect(inviter.invite_count_general).toBe(0)
    expect(inviter.invite_count_share_on_x).toBe(0)
    expect(rewards(backend)).toEqual([])

    // The invited user got their own pair of links at sign-up.
    const linkOwners = backend.db.database
      .prepare('SELECT count(*) AS n FROM "invite_link" WHERE user_id = ?')
      .get(invited.id) as { n: number }
    expect(linkOwners.n).toBe(2)
  })

  it("credits the inviter once, when the invited user first reserves a tag", async () => {
    const backend = await createTestBackend()
    const inviterCookie = await signIn(backend)
    const general = (await myLinks(backend, inviterCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!
    const friend = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, friend, { extraCookies: `${INVITE_COOKIE_NAME}=${general.code}` })

    const first = await bindReservation(backend, friend.address, "friendo")
    const [inviter, invited] = usersByCreation(backend)
    expect(first).toEqual({ userId: invited.id, inviterId: inviter.id })
    expect(invited.handle).toBe("friendo")
    // The reservation tallies onto the inviter's counter for the link's source type, with the
    // invite reward carrying the friend's handle.
    expect(inviter.invite_count_general).toBe(1)
    expect(inviter.invite_count_share_on_x).toBe(0)
    expect(referrals(backend)).toEqual([
      { inviter_user_id: inviter.id, invited_user_id: invited.id, reserved_at: expect.any(String) },
    ])
    expect(rewards(backend)).toEqual([
      {
        user_id: inviter.id,
        type_id: "invite-signup",
        invited_user_id: invited.id,
        invited_user_handle: "friendo",
      },
    ])

    // A second reservation by the same friend (a re-reserve, a new name) credits nothing more.
    const again = await bindReservation(backend, friend.address, "friendo2")
    expect(again).toEqual({ userId: invited.id, inviterId: null })
    expect(usersByCreation(backend)[1].handle).toBe("friendo2")
    expect(usersByCreation(backend)[0].invite_count_general).toBe(1)
    expect(rewards(backend)).toHaveLength(1)

    // A friend arriving through the share-tag-on-x link bumps the other counter on reserving.
    const shareTag = (await myLinks(backend, inviterCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X,
    )!
    const other = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, other, { extraCookies: `${INVITE_COOKIE_NAME}=${shareTag.code}` })
    expect(usersByCreation(backend)[0].invite_count_share_on_x).toBe(0)
    await bindReservation(backend, other.address, "otherfriend")
    const counts = usersByCreation(backend)[0]
    expect([counts.invite_count_general, counts.invite_count_share_on_x]).toEqual([1, 1])
  })

  it("does not re-attribute on a later sign-in with the cookie still set", async () => {
    const backend = await createTestBackend()
    const inviterCookie = await signIn(backend)
    const [link] = await myLinks(backend, inviterCookie)

    // The SAME signer both times — a returning visitor re-authenticating, not a new one.
    const friend = testSigner(generatePrivateKey())
    const extraCookies = `${INVITE_COOKIE_NAME}=${link.code}`
    await signInWithSiwe(backend, friend, { extraCookies })
    await signInWithSiwe(backend, friend, { extraCookies })

    const counts = backend.db.database
      .prepare(
        `SELECT (SELECT count(*) FROM "user") AS users,
                (SELECT count(*) FROM "invite_referral") AS referrals,
                (SELECT count(*) FROM "reward_action") AS rewards,
                (SELECT max("invite_count_general" + "invite_count_share_on_x") FROM "user") AS tallied`,
      )
      .get() as { users: number; referrals: number; rewards: number; tallied: number }
    expect(counts).toEqual({ users: 2, referrals: 1, rewards: 0, tallied: 0 })
  })

  describe("the invite the page arrived with", () => {
    const visits = (backend: TestBackend) =>
      (
        backend.db.database.prepare('SELECT count(*) AS n FROM "invite_link_visit"').get() as {
          n: number
        }
      ).n
    const attributed = (backend: TestBackend) =>
      usersByCreation(backend)
        .map((u) => u.referred_by_invite_code)
        .filter(Boolean)

    /** Two inviters' links, and a new visitor signing up with the given cookie and header. */
    async function signUpWith(cookie: "older" | null, header: "newer" | string | null) {
      const backend = await createTestBackend()
      const [older] = await myLinks(backend, await signIn(backend))
      const [newer] = await myLinks(backend, await signIn(backend))
      const before = visits(backend)
      await signInWithSiwe(backend, testSigner(generatePrivateKey()), {
        extraCookies: cookie ? `${INVITE_COOKIE_NAME}=${older.code}` : undefined,
        extraHeaders:
          header === null
            ? undefined
            : { [INVITE_CODE_HEADER]: header === "newer" ? newer.code : header },
      })
      return { backend, older, newer, newVisits: visits(backend) - before }
    }

    it("wins over an older cookie, and records no invite visit", async () => {
      const { backend, newer, newVisits } = await signUpWith("older", "newer")
      expect(attributed(backend)).toEqual([newer.code])
      expect(newVisits).toBe(0)
    })

    it("credits on its own, without a cookie", async () => {
      const { backend, newer } = await signUpWith(null, "newer")
      expect(attributed(backend)).toEqual([newer.code])
    })

    it("leaves the cookie in charge when absent, malformed or naming no link", async () => {
      for (const header of [null, "hello", "zzzzzzz"]) {
        const { backend, older } = await signUpWith("older", header)
        expect(attributed(backend)).toEqual([older.code])
      }
    })
  })

  it("a sign-up without the cookie is not attributed", async () => {
    const backend = await createTestBackend()
    await signIn(backend)
    const referrals = backend.db.database
      .prepare('SELECT count(*) AS n FROM "invite_referral"')
      .get() as { n: number }
    expect(referrals.n).toBe(0)
  })

  it("rolls the whole attribution back when a write inside it fails", async () => {
    const backend = await createTestBackend()
    const inviterCookie = await signIn(backend)
    const general = (await myLinks(backend, inviterCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!
    await signIn(backend)
    const [, invited] = usersByCreation(backend)

    // Break the last write of the transaction (the referral insert).
    backend.db.database.exec('DROP TABLE "invite_referral"')
    await expect(
      attributeSignUp(backend.db, { id: invited.id, handle: null }, general.code),
    ).rejects.toThrow()

    // Nothing partial survives: the code stamp went with the referral row.
    expect(usersByCreation(backend)[1].referred_by_invite_code).toBeNull()
  })

  it("rolls the whole credit back when a write inside it fails", async () => {
    const backend = await createTestBackend()
    const inviterCookie = await signIn(backend)
    const general = (await myLinks(backend, inviterCookie)).find(
      (l) => l.sourceType === INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE,
    )!
    const friend = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, friend, { extraCookies: `${INVITE_COOKIE_NAME}=${general.code}` })

    // Break the last write of the transaction (the inviter's reward insert).
    backend.db.database.exec('DROP TABLE "reward_action"')
    await expect(
      recordReservation(backend.db, {
        keyId: friend.address.toLowerCase(),
        handle: "friendo",
        holdDeadline: undefined,
      }),
    ).rejects.toThrow()

    // Nothing partial survives: no bound handle, the referral still pending, no counter bump.
    const [inviter, invited] = usersByCreation(backend)
    expect(invited.handle).toBeNull()
    expect(inviter.invite_count_general).toBe(0)
    expect(referrals(backend)[0].reserved_at).toBeNull()
  })
})

describe("reservation ownership", () => {
  it("moves an unclaimed handle between users and refuses an expired replay", async () => {
    const backend = await createTestBackend()
    const first = testSigner(generatePrivateKey())
    const second = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, first)
    await signInWithSiwe(backend, second)
    const userIdFor = (address: string) =>
      (
        backend.db.database
          .prepare('select user_id from "walletAddress" where lower(address) = ?')
          .get(address.toLowerCase()) as { user_id: string }
      ).user_id
    const firstId = userIdFor(first.address)
    const secondId = userIdFor(second.address)

    await bindReservation(backend, first.address, "reused")
    await bindReservation(backend, second.address, "reused")

    expect(usersByCreation(backend).find((user) => user.id === firstId)?.handle).toBeNull()
    expect(usersByCreation(backend).find((user) => user.id === secondId)?.handle).toBe("reused")
    expect((await findInviteByHandle(backend.db, "REUSED"))?.userId).toBe(secondId)
    expect(
      (
        backend.db.database
          .prepare('select count(*) as n from "invite_link" where user_id = ?')
          .get(firstId) as { n: number }
      ).n,
    ).toBe(2)
    expect(() =>
      backend.db.database
        .prepare('update "user" set "handle" = ? where "id" = ?')
        .run("REUSED", firstId),
    ).toThrow()

    await expect(
      recordReservation(backend.db, {
        keyId: first.address,
        handle: "reused",
        holdDeadline: String(Math.floor(Date.now() / 1000) - 1),
      }),
    ).rejects.toThrow("Reservation hold has expired")
    expect((await findInviteByHandle(backend.db, "reused"))?.userId).toBe(secondId)
  })

  it("keeps a reported claim attached to its user", async () => {
    const backend = await createTestBackend()
    const first = testSigner(generatePrivateKey())
    const second = testSigner(generatePrivateKey())
    await signInWithSiwe(backend, first)
    await signInWithSiwe(backend, second)
    await bindReservation(backend, first.address, "claimed")
    const firstId = (await findInviteByHandle(backend.db, "claimed"))?.userId
    backend.db.database
      .prepare('update "user" set "tag_claimed_at" = ? where "handle" = ?')
      .run(new Date().toISOString(), "claimed")

    await expect(bindReservation(backend, second.address, "claimed")).rejects.toThrow()
    expect((await findInviteByHandle(backend.db, "claimed"))?.userId).toBe(firstId)
    expect(usersByCreation(backend).filter((user) => user.handle === "claimed")).toHaveLength(1)
  })
})

const storedCardKeys = (backend: TestBackend) =>
  (
    backend.db.database.prepare('SELECT og_image_key FROM "invite_link"').all() as {
      og_image_key: string | null
    }[]
  ).map((row) => row.og_image_key)

const landingPage = async (backend: TestBackend, path: string) =>
  (await backend.handler(new Request(`${backend.baseURL}/invite/${path}`))).text()

describe("OG card wiring", () => {
  it("stamps the generated card on the links and serves it in the landing page", async () => {
    const ensure = vi.fn(async (handle: string) => ogImageKey(handle))
    const og: OgImageService = {
      ensure,
      publicUrl: (key) => `https://cards.example/${key}`,
    }
    const backend = await createTestBackend("http://localhost:3000", { og })
    // A siwe sign-up carries no handle yet; picking a name (update-user) is what the campaign's
    // reserve flow does, and /api/invites/mine is what notices the still-missing card and
    // (re)triggers background generation with the now-current handle.
    const cookie = await signInAndPickName(backend, "goosetavo")
    await myLinks(backend, cookie)

    // Generation runs off-request; wait for the key to land on the links.
    await vi.waitFor(() => {
      expect(storedCardKeys(backend)).toEqual(["og/v2/goosetavo.png", "og/v2/goosetavo.png"])
    })
    expect(ensure).toHaveBeenCalledTimes(1)

    const links = await myLinks(backend, cookie)
    for (const link of links) {
      expect(link.ogImageUrl).toBe("https://cards.example/og/v2/goosetavo.png")
    }

    const html = await landingPage(backend, links[0].code)
    expect(html).toContain(
      'property="og:image" content="https://cards.example/og/v2/goosetavo.png"',
    )
    expect(html).toContain(
      'name="twitter:image" content="https://cards.example/og/v2/goosetavo.png"',
    )
    expect(html).toContain('property="og:image:height" content="630"')
    expect(html).toContain("summary_large_image")
    expect(ensure).toHaveBeenCalledTimes(1)
  })

  it("replaces an outdated card from a public visit, without the owner signing in", async () => {
    const ensure = vi.fn(async (handle: string) => ogImageKey(handle))
    const og: OgImageService = { ensure, publicUrl: (key) => `https://cards.example/${key}` }
    const backend = await createTestBackend("http://localhost:3000", { og })
    const cookie = await signInAndPickName(backend, "goosetavo")
    await myLinks(backend, cookie)
    await vi.waitFor(() => expect(storedCardKeys(backend)[0]).toBe("og/v2/goosetavo.png"))
    // A card from before the versioned keys.
    backend.db.database.prepare('UPDATE "invite_link" SET og_image_key = ?').run("og/goosetavo.png")
    ensure.mockClear()

    const html = await landingPage(backend, "@goosetavo")
    expect(ensure).toHaveBeenCalledWith("goosetavo", undefined)
    expect(html).toContain(
      'property="og:image" content="https://cards.example/og/v2/goosetavo.png"',
    )
    expect(html).toContain(
      'name="twitter:image" content="https://cards.example/og/v2/goosetavo.png"',
    )
    expect(html).not.toContain("og/goosetavo.png")
    expect(storedCardKeys(backend)).toEqual(["og/v2/goosetavo.png", "og/v2/goosetavo.png"])
  })

  it("serves the site card while an outdated card is still rendering elsewhere", async () => {
    // Another instance holds the generation lease: ensure answers null.
    const ensure = vi.fn(async () => null)
    const og: OgImageService = { ensure, publicUrl: (key) => `https://cards.example/${key}` }
    const backend = await createTestBackend("http://localhost:3000", { og })
    const cookie = await signInAndPickName(backend, "goosetavo")
    backend.db.database.prepare('UPDATE "invite_link" SET og_image_key = ?').run("og/goosetavo.png")

    const [link] = await myLinks(backend, cookie)
    expect(link.ogImageUrl).toBe("https://cards.example/og/v2/goosetavo.png")
    expect(await cardStillGenerating(backend, cookie)).toBe(true)

    const html = await landingPage(backend, link.code)
    expect(ensure).toHaveBeenCalledWith("goosetavo", undefined)
    expect(html).toContain('property="og:image" content="http://localhost:3000/og.png"')
    expect(html).toContain('property="og:image:height" content="600"')
    expect(html).not.toContain("cards.example")
    expect(storedCardKeys(backend)).toEqual(["og/goosetavo.png", "og/goosetavo.png"])
  })
  it("hands a render that outlasts the wait to the background runner, which takes over its lease", async () => {
    const backend = await createTestBackend("http://localhost:3000")
    const og: OgImageService = {
      ensure: () => new Promise(() => {}),
      publicUrl: (key) => `https://cards.example/${key}`,
    }
    const ensureOgImage = vi.fn(async () => {})
    const owner = { id: "user-1", handle: "goosetavo" }

    expect(await ensureOgImageWithin(backend.db, og, { ensureOgImage }, owner, 10)).toBeNull()
    expect(ensureOgImage).toHaveBeenCalledWith(owner, { takeover: true })
  })
})

describe("dev disk store", () => {
  it("stores the card locally and serves it via /api/og-images", async () => {
    const dir = await mkdtemp(join(tmpdir(), "og-serve-"))
    const og = createOgImageService(
      {
        bucket: undefined,
        region: undefined,
        accessKeyId: undefined,
        secretAccessKey: undefined,
        publicBaseUrl: undefined,
        localDir: dir,
      },
      { generate: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    )!
    const backend = await createTestBackend("http://localhost:3000", {
      og,
      campaign: { ogImagesDir: dir },
    })
    const cookie = await signInAndPickName(backend, "goosetavo")
    await myLinks(backend, cookie)

    await vi.waitFor(async () => {
      const links = await myLinks(backend, cookie)
      expect(links[0].ogImageUrl).toBe("/api/og-images/og/v2/goosetavo.png")
      expect(await cardStillGenerating(backend, cookie)).toBe(false)
    })

    const served = await backend.handler(
      new Request(`${backend.baseURL}/api/og-images/og/v2/goosetavo.png`),
    )
    expect(served.status).toBe(200)
    expect(served.headers.get("content-type")).toBe("image/png")
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    )

    // Traversal-shaped and unknown keys 404.
    for (const path of [
      "/api/og-images/og/../secrets.png",
      "/api/og-images/og/v2/../../secrets.png",
      "/api/og-images/og/v2/x/goosetavo.png",
      "/api/og-images/og/missing.png",
    ]) {
      const res = await backend.handler(new Request(`${backend.baseURL}${path}`))
      expect(res.status).toBe(404)
    }
  })
})

describe("invite domain middleware rewrite", () => {
  const request = (url: string) => new Request(url)
  const API_ORIGIN = "https://api.campaign.zk.money"

  it("rewrites <invite-domain>/<code> to the AWS invite landing page", () => {
    const res = inviteDomainRewrite(
      request("https://invite.zk.money/k7mv2xq"),
      "https://invite.zk.money",
      API_ORIGIN,
    )
    expect(res?.headers.get("x-middleware-rewrite")).toBe(
      "https://api.campaign.zk.money/invite/k7mv2xq",
    )
  })

  it("rewrites <invite-domain>/@<tag> to the tag landing page, the code form untouched", () => {
    for (const [path, landing] of [
      ["/@alice", "/invite/@alice"],
      ["/@HonkGoose", "/invite/@HonkGoose"],
      ["/%40alice", "/invite/@alice"],
      ["/@chrs999", "/invite/@chrs999"],
      ["/chrs999", "/invite/chrs999"],
    ]) {
      const res = inviteDomainRewrite(
        request(`https://invite.zk.money${path}`),
        "https://invite.zk.money",
        API_ORIGIN,
      )
      expect(res?.headers.get("x-middleware-rewrite"), path).toBe(
        `https://api.campaign.zk.money${landing}`,
      )
    }
    for (const path of ["/alice", "/@al", "/@-alice", "/@alice/", "/@a_lice"]) {
      expect(
        inviteDomainRewrite(
          request(`https://invite.zk.money${path}`),
          "https://invite.zk.money",
          API_ORIGIN,
        ),
        path,
      ).toBeUndefined()
    }
  })

  it("leaves other hosts, path-flavor bases, and non-codes alone", () => {
    expect(
      inviteDomainRewrite(
        request("https://zk.money/k7mv2xq"),
        "https://invite.zk.money",
        API_ORIGIN,
      ),
    ).toBeUndefined()
    expect(
      inviteDomainRewrite(
        request("http://localhost:3000/k7mv2xq"),
        "http://localhost:3000/invite",
        API_ORIGIN,
      ),
    ).toBeUndefined()
    expect(
      inviteDomainRewrite(
        request("https://invite.zk.money/about"),
        "https://invite.zk.money",
        API_ORIGIN,
      ),
    ).toBeUndefined()
    expect(
      inviteDomainRewrite(request("https://invite.zk.money/k7mv2xq"), undefined, API_ORIGIN),
    ).toBeUndefined()
    // Without the API origin there is nowhere to rewrite to; let the request through.
    expect(
      inviteDomainRewrite(
        request("https://invite.zk.money/k7mv2xq"),
        "https://invite.zk.money",
        undefined,
      ),
    ).toBeUndefined()
  })
})

describe("basic auth protects invite landing pages", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("gates every invite-link flavor while leaving card images public", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    vi.stubEnv("INVITE_LINK_BASE_URL", "https://invite.zk.money")
    vi.stubEnv("CAMPAIGN_API_ORIGIN", "https://api.campaign.zk.money")

    // Card images stay reachable by preview crawlers.
    expect(await middleware(new Request("https://zk.money/og.png"))).toBeUndefined()

    // Every landing-page mount challenges anonymous visitors.
    for (const url of [
      "https://zk.money/invite/k7mv2xq",
      "https://zk.money/invite/@alice",
      "https://zk.money/api/invite-visit/k7mv2xq",
      "https://invite.zk.money/k7mv2xq",
      "https://invite.zk.money/@alice",
    ]) {
      const res = await middleware(new Request(url))
      expect(res?.status, url).toBe(401)
      expect(res?.headers.get("WWW-Authenticate"), url).toContain("Basic")
    }

    // Correct credentials let both the path flavor through and the dedicated flavor rewrite.
    const authorization = `Basic ${btoa("user:pass")}`
    // Both remember the login with a cookie.
    const passed = await middleware(
      new Request("https://zk.money/invite/k7mv2xq", { headers: { authorization } }),
    )
    expect(passed?.headers.get("x-middleware-next")).toBe("1")
    expect(passed?.headers.get("Set-Cookie")).toContain("__Host-basic-auth=")
    const rewrite = await middleware(
      new Request("https://invite.zk.money/k7mv2xq", { headers: { authorization } }),
    )
    expect(rewrite?.headers.get("x-middleware-rewrite")).toBe(
      "https://api.campaign.zk.money/invite/k7mv2xq",
    )
    expect(rewrite?.headers.get("Set-Cookie")).toContain("__Host-basic-auth=")

    // Everything else still pays the gate.
    for (const url of [
      "https://zk.money/",
      "https://zk.money/invite/not-a-code",
      "https://zk.money/api/admission",
    ]) {
      const res = await middleware(new Request(url))
      expect(res?.status).toBe(401)
      expect(res?.headers.get("WWW-Authenticate")).toContain("Basic")
    }
  })

  it("the root landing page accepts the credentials as query params, and only the root", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")

    expect(await middleware(new Request("https://zk.money/?user=user&pass=pass"))).toBeUndefined()

    // Wrong or missing credentials, or any other path: still challenged.
    for (const url of [
      "https://zk.money/?user=user&pass=wrong",
      "https://zk.money/?user=user",
      "https://zk.money/queue?user=user&pass=pass",
      "https://zk.money/assets/index.js?user=user&pass=pass",
    ]) {
      expect((await middleware(new Request(url)))?.status).toBe(401)
    }
  })

  it("the API itself never gates: basic auth is front-end middleware only", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    const backend = await createTestBackend()

    const res = await backend.handler(new Request(`${backend.baseURL}/api/eligibility/root`))
    expect(res.status).toBe(200)
    const landing = await backend.handler(new Request(`${backend.baseURL}/invite/k7mv2xq`))
    expect(landing.status).toBe(302)
  })
})
