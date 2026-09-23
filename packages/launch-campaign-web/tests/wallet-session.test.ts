/**
 * The signed-in return leg of a campaign sign-in (POST /api/auth/wallet-session): the wallet's
 * bootstrap-key proof opens the campaign's own session, for the user the key signed up as, and the
 * authenticated actions a reservation owner needs then answer on that cookie. The admission check
 * alone never did.
 */
import { describe, expect, it } from "vitest"
import { admissionVerifyPreimage } from "../lib/admissionPreimage"
import { walletSessionPreimage } from "../lib/walletSession"
import {
  bindReservation,
  createTestBackend,
  signInWithSiwe,
  testSigner,
  type TestBackend,
} from "./helpers"

const STATE = "c2lnbi1pbi1pbnRlbnQtc3RhdGUtMzItYnl0ZXM"

async function proofFor(
  signer: ReturnType<typeof testSigner>,
  state = STATE,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const signature = await signer.signMessage({
    message: walletSessionPreimage(signer.address, state, timestamp),
  })
  return { address: signer.address, state, timestamp, signature }
}

function postSession(backend: TestBackend, body: unknown, cookie?: string) {
  return backend.handler(
    new Request(`${backend.baseURL}/api/auth/wallet-session`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }),
  )
}

function get(backend: TestBackend, path: string, cookie: string) {
  return backend.handler(
    new Request(`${backend.baseURL}${path}`, { headers: { cookie, accept: "application/json" } }),
  )
}

const sessionCookie = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .find((pair) => pair.includes("session_token=") && !pair.endsWith("="))

/** A user the campaign knows: signed up over siwe, with a reserved name. */
async function reservedUser(backend: TestBackend, handle = "alice") {
  const signer = testSigner()
  await signInWithSiwe(backend, signer)
  await bindReservation(backend, signer.address, handle)
  return signer
}

describe("POST /api/auth/wallet-session", () => {
  it("opens a session for the key the campaign knows, with no cookie sent", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)

    const res = await postSession(backend, await proofFor(signer))
    expect(res.status).toBe(200)
    const cookie = sessionCookie(res)
    expect(cookie).toBeDefined()

    const session = await get(backend, "/api/auth/get-session", cookie!)
    expect(session.status).toBe(200)
    expect(((await session.json()) as { user: { handle: string } }).user.handle).toBe("alice")
  })

  it("the session it opens carries the reservation owner's authenticated actions", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)
    const cookie = sessionCookie(await postSession(backend, await proofFor(signer)))!

    const admission = await get(backend, "/api/admission", cookie)
    expect(admission.status).toBe(200)
    expect(await admission.json()).toMatchObject({ status: "queued" })
    expect((await get(backend, "/api/eligibility/claims", cookie)).status).toBe(200)
    expect((await get(backend, "/api/invites/mine", cookie)).status).toBe(200)
  })

  it("the admission check still opens nothing: only the session route sets a cookie", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)
    const timestamp = Math.floor(Date.now() / 1000)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/admission/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address: signer.address,
          timestamp,
          signature: await signer.signMessage({
            message: admissionVerifyPreimage(signer.address, timestamp),
          }),
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  it("a proof answers one sign-in: the same state is refused a second time", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)
    const proof = await proofFor(signer)
    expect((await postSession(backend, proof)).status).toBe(200)
    const replay = await postSession(backend, proof)
    expect(replay.status).toBe(401)
    expect(sessionCookie(replay)).toBeUndefined()
    // A fresh intent from the same key signs in again.
    expect(
      (await postSession(backend, await proofFor(signer, "YW5vdGhlci1pbnRlbnQtc3RhdGU"))).status,
    ).toBe(200)
  })

  it("a key the campaign never saw is refused, not signed up", async () => {
    const backend = await createTestBackend()
    const res = await postSession(backend, await proofFor(testSigner()))
    expect(res.status).toBe(404)
    expect(sessionCookie(res)).toBeUndefined()
    const users = backend.db.database.prepare(`select count(*) as n from "user"`).get() as {
      n: number
    }
    expect(users.n).toBe(0)
  })

  it("a signature over another key, state or time is refused", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)
    const other = testSigner()
    const proof = await proofFor(signer)
    expect((await postSession(backend, { ...proof, address: other.address })).status).toBe(401)
    expect(
      (await postSession(backend, { ...proof, state: "YW5vdGhlci1pbnRlbnQtc3RhdGU" })).status,
    ).toBe(401)
    expect((await postSession(backend, { ...proof, timestamp: proof.timestamp - 1 })).status).toBe(
      401,
    )
    const stale = await proofFor(signer, STATE, Math.floor(Date.now() / 1000) - 600)
    expect((await postSession(backend, stale)).status).toBe(401)
  })

  it("a malformed payload is a 400", async () => {
    const backend = await createTestBackend()
    expect((await postSession(backend, {})).status).toBe(400)
    expect(
      (await postSession(backend, { ...(await proofFor(testSigner())), state: "short" })).status,
    ).toBe(400)
  })

  it("replaces the session another key holds in this browser", async () => {
    const backend = await createTestBackend()
    const bob = await signInWithSiwe(backend)
    const alice = await reservedUser(backend)
    const res = await postSession(backend, await proofFor(alice), bob.header())
    expect(res.status).toBe(200)
    const session = await get(backend, "/api/auth/get-session", sessionCookie(res)!)
    expect(((await session.json()) as { user: { handle: string } }).user.handle).toBe("alice")
  })

  it("sign-out ends the session it opened, and answers 200 with nothing to end", async () => {
    const backend = await createTestBackend()
    const signer = await reservedUser(backend)
    const cookie = sessionCookie(await postSession(backend, await proofFor(signer)))!
    const signOut = (c?: string) =>
      backend.handler(
        new Request(`${backend.baseURL}/api/auth/sign-out`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(c ? { cookie: c } : {}) },
          body: "{}",
        }),
      )
    expect((await signOut(cookie)).status).toBe(200)
    const after = await get(backend, "/api/auth/get-session", cookie)
    expect(after.status).toBe(200)
    expect(((await after.json()) as { user?: unknown } | null)?.user).toBeUndefined()
    expect((await signOut()).status).toBe(200)
  })
})
