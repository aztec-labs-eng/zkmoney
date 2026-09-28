// The session's own Registry owner: the queue page compares it with the chain before it hands a
// registered tag to the wallet, so it must answer for the key the session signs in with.
import { afterEach, describe, expect, it } from "vitest"
import {
  bindReservation,
  createTestBackend,
  fakeClaimServer,
  signInWithSiwe,
  testSigner,
  type ClaimServerReply,
} from "./helpers"

const ACCOUNT = `0x${"cd".repeat(20)}`

let close: (() => void) | undefined
afterEach(() => close?.())

async function backendPredicting(
  reply: ClaimServerReply = { status: 200, body: { account: ACCOUNT } },
) {
  const { url, server, seen } = await fakeClaimServer(() => reply)
  close = () => {
    server.closeAllConnections()
    server.close()
  }
  const backend = await createTestBackend("http://localhost:3000", {
    campaign: { accountServiceUrl: url },
  })
  return { backend, seen }
}

const owner = (backend: Awaited<ReturnType<typeof createTestBackend>>, cookie?: string) =>
  backend.handler(
    new Request(`${backend.baseURL}/api/registration/owner`, {
      headers: cookie ? { cookie } : {},
    }),
  )

describe("GET /api/registration/owner", () => {
  it("answers the session's handle and the account predicted for its key", async () => {
    const { backend, seen } = await backendPredicting()
    const signer = testSigner()
    const jar = await signInWithSiwe(backend, signer)
    await bindReservation(backend, signer.address, "alice")

    const res = await owner(backend, jar.header())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ handle: "alice", account: ACCOUNT })
    expect(seen.map((r) => r.url)).toEqual([
      `/domain/account?bootstrap=${signer.address.toLowerCase()}`,
    ])
  })

  it("refuses a visitor without a session", async () => {
    const { backend, seen } = await backendPredicting()

    expect((await owner(backend)).status).toBe(401)
    expect(seen).toEqual([])
  })

  it("has nothing for a session that reserved no tag", async () => {
    const { backend, seen } = await backendPredicting()
    const jar = await signInWithSiwe(backend, testSigner())

    expect((await owner(backend, jar.header())).status).toBe(404)
    expect(seen).toEqual([])
  })

  it("relays a claim server that cannot predict the account", async () => {
    const { backend } = await backendPredicting({ status: 404, body: { error: "no factory" } })
    const signer = testSigner()
    const jar = await signInWithSiwe(backend, signer)
    await bindReservation(backend, signer.address, "alice")

    expect((await owner(backend, jar.header())).status).toBe(503)
  })
})
