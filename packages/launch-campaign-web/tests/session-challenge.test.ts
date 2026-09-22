/**
 * The wallet's way into a campaign session: it holds the bootstrap key after its own passkey
 * sign-in, asks this API for a SIWE message, signs it, and the campaign page verifies the
 * signature. The session that results is the one the authenticated actions need.
 */
import { describe, expect, it } from "vitest"
import { CAMPAIGN_SIWE_CHAIN_ID } from "../src/registration/siweMessage"
import {
  bindReservation,
  CookieJar,
  createTestBackend,
  signInWithSiwe,
  testSigner,
} from "./helpers"

const json = (
  backend: Awaited<ReturnType<typeof createTestBackend>>,
  path: string,
  body: unknown,
  cookie = "",
) =>
  backend.handler(
    new Request(`${backend.baseURL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }),
  )

describe("POST /api/session/challenge", () => {
  it("challenges the wallet with a message this site's verify accepts, opening the session", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    // A reservation owner: signed up here once, holds a tag, and arrives with no cookie.
    await signInWithSiwe(backend, signer)
    await bindReservation(backend, signer.address, "alice")

    const challenge = await json(backend, "/api/session/challenge", { address: signer.address })
    expect(challenge.status).toBe(200)
    expect(challenge.headers.get("access-control-allow-origin")).toBe("*")
    const { message } = (await challenge.json()) as { message: string }
    const lines = message.split("\n")
    expect(lines[0]).toBe(
      `${new URL(backend.baseURL).host} wants you to sign in with your Ethereum account:`,
    )
    expect(lines[1]).toBe(signer.address)
    expect(lines).toContain(`Chain ID: ${CAMPAIGN_SIWE_CHAIN_ID}`)
    expect(lines.find((line) => line.startsWith("Nonce: "))).toMatch(/^Nonce: \S+$/)

    // What the wallet does, then what the campaign page does with the fragment.
    const signature = await signer.signMessage({ message })
    const verify = await json(backend, "/api/auth/siwe/verify", {
      message,
      signature,
      walletAddress: signer.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    })
    expect(verify.status).toBe(200)
    const jar = new CookieJar()
    jar.store(verify)
    expect(jar.header()).not.toBe("")

    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, { headers: { cookie: jar.header() } }),
    )
    expect(((await session.json()) as { user?: { handle?: string } }).user?.handle).toBe("alice")

    // The authenticated actions are reachable again: the claim gate is past its session check.
    const claim = await json(backend, "/api/eligibility/claim", {}, jar.header())
    expect(claim.status).not.toBe(401)
    const mine = await backend.handler(
      new Request(`${backend.baseURL}/api/invites/mine`, { headers: { cookie: jar.header() } }),
    )
    expect(mine.status).toBe(200)
  })

  it("a proof is single-use: replaying it is refused", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)
    const { message } = (await (
      await json(backend, "/api/session/challenge", { address: signer.address })
    ).json()) as { message: string }
    const signature = await signer.signMessage({ message })
    const body = {
      message,
      signature,
      walletAddress: signer.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    }
    expect((await json(backend, "/api/auth/siwe/verify", body)).status).toBe(200)
    expect((await json(backend, "/api/auth/siwe/verify", body)).status).toBe(401)
  })

  it("a key the campaign never saw gets no session from a challenge either", async () => {
    const backend = await createTestBackend()
    const stranger = testSigner()
    const { message } = (await (
      await json(backend, "/api/session/challenge", { address: stranger.address })
    ).json()) as { message: string }
    const signature = await stranger.signMessage({ message })
    const verify = await json(backend, "/api/auth/siwe/verify", {
      message,
      signature,
      walletAddress: stranger.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    })
    // Better Auth signs a first-time address up; it holds no tag, so the shell lands on Landing.
    const jar = new CookieJar()
    jar.store(verify)
    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, { headers: { cookie: jar.header() } }),
    )
    const user = ((await session.json()) as { user?: { handle?: string | null } }).user
    expect(user?.handle ?? null).toBeNull()
  })

  it("refuses anything but an address", async () => {
    const backend = await createTestBackend()
    expect((await json(backend, "/api/session/challenge", { address: "alice" })).status).toBe(400)
    expect((await json(backend, "/api/session/challenge", {})).status).toBe(400)
  })
})
