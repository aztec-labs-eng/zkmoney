import { describe, expect, it } from "vitest"
import { generatePrivateKey } from "viem/accounts"
import { bindReservation, createTestBackend, pickName, signInWithSiwe, testSigner } from "./helpers"
import { ELIGIBLE_ADDRESS_CATEGORY_ID } from "../lib/eligibility/constants"
import { dbRun } from "../src/api/db"
import { CAMPAIGN_SIWE_CHAIN_ID, buildSiweMessage } from "../src/registration/siweMessage"

describe("campaign sign-in (siwe)", () => {
  it("issues a nonce for a fresh address", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/nonce`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletAddress: signer.address, chainId: CAMPAIGN_SIWE_CHAIN_ID }),
      }),
    )
    expect(res.status).toBe(200)
    const { nonce } = (await res.json()) as { nonce: string }
    expect(nonce).toBeTruthy()
  })

  it("verifies, creates DB-backed user/walletAddress/account/session rows, and sets an HTTP-only cookie", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const jar = await signInWithSiwe(backend, signer)

    const sessionCookie = jar.header()
    expect(sessionCookie).toContain("better-auth.session_token=")

    const d = backend.db.database
    const users = d.prepare('SELECT * FROM "user"').all() as Record<string, unknown>[]
    expect(users).toHaveLength(1)
    // No real email is collected; better-auth's non-null unique constraint is satisfied by a
    // synthetic one derived from the address (createCampaignSiwePlugin's emailDomainName). Case
    // is better-auth's own normalization, not something this test should pin.
    expect((users[0].sign_in_identifier as string).toLowerCase()).toBe(
      `${signer.address.toLowerCase()}@wallet.invalid`,
    )
    expect(users[0].handle).toBeNull()

    const wallets = d.prepare('SELECT * FROM "walletAddress"').all() as Record<string, unknown>[]
    expect(wallets).toHaveLength(1)
    expect((wallets[0].address as string).toLowerCase()).toBe(signer.address.toLowerCase())
    expect(wallets[0].chain_id).toBe(CAMPAIGN_SIWE_CHAIN_ID)

    const accounts = d.prepare('SELECT * FROM "account"').all() as Record<string, unknown>[]
    expect(accounts).toHaveLength(1)
    expect(accounts[0].provider_id).toBe("siwe")

    const sessions = d.prepare('SELECT * FROM "session"').all() as Record<string, unknown>[]
    expect(sessions).toHaveLength(1)

    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, { headers: { cookie: jar.header() } }),
    )
    expect(session.status).toBe(200)
    const sessionBody = (await session.json()) as { user: { name: string; handle: string | null } }
    expect(sessionBody.user.handle).toBeNull()
  })

  it("reuses the SAME user for a repeat sign-in from the same address", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)
    await signInWithSiwe(backend, signer)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all()
    expect(users).toHaveLength(1)
  })

  it("uses Secure __Secure- cookies on an https baseURL", async () => {
    const backend = await createTestBackend("https://campaign.zk.money")
    const jar = await signInWithSiwe(backend)
    const sessionCookie = jar.header()
    expect(sessionCookie).toMatch(/__Secure-/)
  })

  it("rejects a signature that does not match the claimed address", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const impostor = testSigner(generatePrivateKey())

    const nonceRes = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/nonce`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletAddress: signer.address, chainId: CAMPAIGN_SIWE_CHAIN_ID }),
      }),
    )
    const { nonce } = (await nonceRes.json()) as { nonce: string }
    const message = buildSiweMessage({
      domain: new URL(backend.baseURL).host,
      address: signer.address,
      uri: backend.baseURL,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
      nonce,
    })
    // Signed by a DIFFERENT key than the one claimed in the request body.
    const signature = await impostor.signMessage({ message })

    const verify = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message,
          signature,
          walletAddress: signer.address,
          chainId: CAMPAIGN_SIWE_CHAIN_ID,
        }),
      }),
    )
    expect(verify.status).toBe(401)
    expect(backend.db.database.prepare('SELECT * FROM "user"').all()).toHaveLength(0)
  })

  it("rejects a reused nonce (replay)", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const nonceRes = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/nonce`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletAddress: signer.address, chainId: CAMPAIGN_SIWE_CHAIN_ID }),
      }),
    )
    const { nonce } = (await nonceRes.json()) as { nonce: string }
    const message = buildSiweMessage({
      domain: new URL(backend.baseURL).host,
      address: signer.address,
      uri: backend.baseURL,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
      nonce,
    })
    const signature = await signer.signMessage({ message })
    const body = JSON.stringify({
      message,
      signature,
      walletAddress: signer.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    })
    const first = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    )
    expect(first.status).toBe(200)
    const second = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/siwe/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    )
    expect(second.status).toBe(401)
  })
})

describe("get-session response minimization", () => {
  it("rejects protected endpoints without a session and for a forged token", async () => {
    const backend = await createTestBackend()
    const bare = await backend.handler(new Request(`${backend.baseURL}/api/admission`))
    expect(bare.status).toBe(401)
    const forged = await backend.handler(
      new Request(`${backend.baseURL}/api/admission`, {
        headers: { cookie: "better-auth.session_token=forged-token.forged-signature" },
      }),
    )
    expect(forged.status).toBe(401)
  })

  it("returns exactly the consumed user fields, no session record", async () => {
    const backend = await createTestBackend()
    const jar = await signInWithSiwe(backend)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(["user"])
    const user = body.user as Record<string, unknown>
    expect(Object.keys(user).sort()).toEqual([
      "handle",
      "id",
      "image",
      "inviteCountGeneral",
      "inviteCountShareOnX",
      "name",
      "tagEarned",
    ])
    expect(user.tagEarned).toBe(false)
  })

  it("says the tag is earned off the same rows the entitlement push counts", async () => {
    const backend = await createTestBackend()
    const jar = await signInWithSiwe(backend)
    const sessionUser = async () => {
      const res = await backend.handler(
        new Request(`${backend.baseURL}/api/auth/get-session`, {
          headers: { cookie: jar.header() },
        }),
      )
      return (await res.json()).user as Record<string, unknown>
    }
    const before = await sessionUser()
    expect(before.tagEarned).toBe(false)
    await dbRun(
      backend.db,
      `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
       values ('c1', ?, ?, '0x01', '0x00', '0x00', ?)`,
      [before.id as string, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER, new Date().toISOString()],
    )
    expect((await sessionUser()).tagEarned).toBe(true)
  })

  it("keeps the session when the camp read fails", async () => {
    const backend = await createTestBackend()
    const jar = await signInWithSiwe(backend)
    await dbRun(backend.db, `drop table "eligibility_claim"`, [])
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(res.status).toBe(200)
    const user = ((await res.json()) as { user: Record<string, unknown> }).user
    expect(user.tagEarned).toBe(false)
  })
})

describe("update-user", () => {
  it("lets the reserve flow restate the handle for its own key, but not the server-derived fields", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const cookie = (await signInWithSiwe(backend, signer)).header()
    await bindReservation(backend, signer.address, "alice")

    const badWrite = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice",
          bootstrapAddress: signer.address,
          pastZkmoneyUser: true,
        }),
      }),
    )
    expect(badWrite.status).toBe(400)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(users[0].past_zkmoney_user).toBeFalsy()

    // The same write, minus the frozen field, goes through and answers with the bound user.
    const ok = await pickName(backend, cookie, "alice", signer.address)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ user: expect.objectContaining({ handle: "alice" }) })
    const updated = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(updated[0].handle).toBe("alice")
  })

  it("409s a handle that does not match the reservation, and any handle before one", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const cookie = (await signInWithSiwe(backend, signer)).header()

    const unreserved = await pickName(backend, cookie, "alice", signer.address)
    expect(unreserved.status).toBe(409)

    await bindReservation(backend, signer.address, "alice")
    const other = await pickName(backend, cookie, "bob", signer.address)
    expect(other.status).toBe(409)
    expect(await other.json()).toMatchObject({
      statusMessage: "The handle does not match the reserved name",
    })
    const users = backend.db.database.prepare('SELECT handle FROM "user"').all()
    expect(users).toEqual([{ handle: "alice" }])
  })

  it("400s a handle write that names no bootstrap address", async () => {
    const backend = await createTestBackend()
    const cookie = (await signInWithSiwe(backend)).header()
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ handle: "alice" }),
      }),
    )
    expect(res.status).toBe(400)
  })

  it("409s a handle write whose named key the session does not own", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const cookie = (await signInWithSiwe(backend, signer)).header()
    const stranger = testSigner()
    const res = await pickName(backend, cookie, "alice", stranger.address)
    expect(res.status).toBe(409)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(users[0].handle).toBeNull()
  })
})

describe("contact email", () => {
  it("is settable via update-user and lands in the email column", async () => {
    const backend = await createTestBackend()
    const jar = await signInWithSiwe(backend)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: JSON.stringify({ contactEmail: "goose@example.com" }),
      }),
    )
    expect(res.status).toBe(200)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(users[0].email).toBe("goose@example.com")
    // The saved address is server-side only; get-session never returns it.
    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    const body = (await session.json()) as { user: Record<string, unknown> } | null
    expect(body?.user).not.toHaveProperty("contactEmail")
  })
})

describe("sign out", () => {
  it("revokes the DB session and clears the cookie", async () => {
    const backend = await createTestBackend()
    const jar = await signInWithSiwe(backend)

    const signOut = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: "{}",
      }),
    )
    expect(signOut.status).toBe(200)
    expect(backend.db.database.prepare('SELECT * FROM "session"').all()).toHaveLength(0)

    // The old cookie no longer authenticates even if the client kept it.
    const staleCookie = jar.header()
    jar.store(signOut)
    expect(jar.has("better-auth.session_token")).toBe(false)
    const rewards = await backend.handler(
      new Request(`${backend.baseURL}/api/admission`, { headers: { cookie: staleCookie } }),
    )
    expect(rewards.status).toBe(401)
    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: staleCookie },
      }),
    )
    expect(await session.json()).toBeNull()
  })
})
