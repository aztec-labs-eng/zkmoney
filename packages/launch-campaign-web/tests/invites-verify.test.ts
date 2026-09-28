import { describe, expect, it } from "vitest"
import { admissionVerifyPreimage } from "../lib/admissionPreimage"
import { INVITE_CODE_RE, tagInviteUrl } from "../lib/invite/constants"
import { dbRun } from "../src/api/db"
import { createTestBackend, signInWithSiwe, testSigner, type TestBackend } from "./helpers"

async function signedBody(signer: ReturnType<typeof testSigner>) {
  const timestamp = Math.floor(Date.now() / 1000)
  return {
    address: signer.address,
    timestamp,
    signature: await signer.signMessage({
      message: admissionVerifyPreimage(signer.address, timestamp),
    }),
  }
}

const post = (backend: TestBackend, body: unknown) =>
  backend.handler(
    new Request(`${backend.baseURL}/api/invites/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

describe("POST /api/invites/verify", () => {
  it("serves the signed-up key's links, the same ones the session route serves", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    const jar = await signInWithSiwe(backend, signer)

    const res = await post(backend, await signedBody(signer))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("private, no-store")
    const body = (await res.json()) as {
      links: { sourceType: string; url: string; tagUrl: string | null }[]
    }
    expect(body.links.map((l) => l.sourceType).sort()).toEqual(["general-invite", "share-tag-on-x"])
    for (const link of body.links) {
      expect(INVITE_CODE_RE.test(new URL(link.url).pathname.split("/").pop()!)).toBe(true)
      expect(link.tagUrl).toBeNull()
    }

    const mine = await backend.handler(
      new Request(`${backend.baseURL}/api/invites/mine`, { headers: { cookie: jar.header() } }),
    )
    expect(((await mine.json()) as { links: unknown }).links).toEqual(body.links)

    await dbRun(backend.db, `update "user" set "handle" = 'goose'`, [])
    const tagged = (await (await post(backend, await signedBody(signer))).json()) as typeof body
    for (const link of tagged.links) expect(link.tagUrl).toBe(tagInviteUrl(link.url, "goose"))
  })

  it("rejects a signature by a different key", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)
    const impostor = await signedBody(testSigner())
    expect((await post(backend, { ...impostor, address: signer.address })).status).toBe(401)
  })

  it("404s a validly-signed key that never signed up", async () => {
    const backend = await createTestBackend()
    expect((await post(backend, await signedBody(testSigner()))).status).toBe(404)
  })

  it("400s a malformed payload", async () => {
    const backend = await createTestBackend()
    expect((await post(backend, { address: "0xnothex" })).status).toBe(400)
  })
})
