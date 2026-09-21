import { createServer, type IncomingMessage, type Server } from "node:http"
import { namehash } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  proxyCheckAvailability,
  proxyPredictAccount,
  proxyReserveName,
} from "../src/api/registration"
import {
  AccountServiceError,
  isNameBlocked,
  isNameReserved,
  isTransientConflict,
} from "../src/registration/accountServiceClient"

afterEach(() => vi.unstubAllGlobals())

/** A one-shot stand-in claim server on an ephemeral port: the proxy dials node:http, not fetch, so
 * a fetch stub would never see the request. Returns the URL plus the captured request. */
async function fakeClaimServer(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ url: string; server: Server; seen: { req?: IncomingMessage; body?: string } }> {
  const seen: { req?: IncomingMessage; body?: string } = {}
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (c) => chunks.push(c as Buffer))
    req.on("end", () => {
      seen.req = req
      seen.body = Buffer.concat(chunks).toString("utf8")
      res.writeHead(status, { "content-type": "application/json", ...headers })
      res.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, server, seen }
}

/** Answers `statuses` in order (last one repeats), counting the calls the proxy actually made. */
async function flakyClaimServer(
  statuses: number[],
  body: unknown,
): Promise<{ url: string; server: Server; calls: () => number }> {
  let n = 0
  const server = createServer((req, res) => {
    req.on("data", () => {})
    req.on("end", () => {
      const status = statuses[Math.min(n++, statuses.length - 1)]
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, server, calls: () => n }
}

const VALID = {
  keyId: "0x1111111111111111111111111111111111111111",
  nameHash: namehash("joetest.oxidestaging.eth"),
  userAddress: "0x1111111111111111111111111111111111111111",
  handle: "joetest",
  ensDomain: "oxidestaging.eth",
  signature: "0xdeadbeef",
  viewerAddress: "203.0.113.5",
}
const PROXY_TOKEN = "shared-proxy-token"
const DEPS = { accountServiceUrl: "http://localhost:5060", trustedProxyToken: PROXY_TOKEN }

describe("proxyReserveName", () => {
  it("rejects a request with no bootstrap signature before ever dialing account-service", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const result = await proxyReserveName(DEPS, { ...VALID, signature: undefined })
    expect(result.status).toBe(400)
    expect(result.body).toMatchObject({
      error: expect.stringContaining("x-obsidion-bootstrap-signature"),
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // The address is only worth anything to account-service alongside the shared token; sending it
  // bare would just be a forgeable header.
  it("withholds the viewer address when no proxy token is configured", async () => {
    const { url, server, seen } = await fakeClaimServer(200, {})
    try {
      await proxyReserveName({ accountServiceUrl: url, trustedProxyToken: "" }, VALID)
      expect(seen.req?.headers["x-obsidion-viewer-ip"]).toBeUndefined()
      expect(seen.req?.headers["x-obsidion-proxy-token"]).toBeUndefined()
    } finally {
      server.close()
    }
  })

  it("rejects a malformed nameHash / userAddress before dialing account-service", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    expect((await proxyReserveName(DEPS, { ...VALID, nameHash: "0xnothex" })).status).toBe(400)
    expect((await proxyReserveName(DEPS, { ...VALID, userAddress: "0xshort" })).status).toBe(400)
    expect((await proxyReserveName(DEPS, { ...VALID, keyId: "" })).status).toBe(400)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // The handle is what gets bound to the user, so it must be the name the claim server reserves.
  it("rejects a handle the nameHash does not commit to before dialing account-service", async () => {
    const { url, server, seen } = await fakeClaimServer(200, {})
    try {
      const deps = { ...DEPS, accountServiceUrl: url }
      expect((await proxyReserveName(deps, { ...VALID, handle: "" })).status).toBe(400)
      expect((await proxyReserveName(deps, { ...VALID, handle: "Joetest" })).status).toBe(400)
      expect((await proxyReserveName(deps, { ...VALID, handle: "joetest2" })).status).toBe(400)
      expect((await proxyReserveName(deps, { ...VALID, ensDomain: "other.eth" })).status).toBe(400)
      expect((await proxyReserveName(deps, { ...VALID, ensDomain: "" })).status).toBe(400)
      expect(seen.req).toBeUndefined()
      // The hash is compared case-insensitively: a checksummed-looking hex is the same node.
      const upper = { ...VALID, nameHash: VALID.nameHash.toUpperCase().replace("0X", "0x") }
      expect((await proxyReserveName(deps, upper)).status).toBe(200)
    } finally {
      server.close()
    }
  })

  it("forwards the signed request to /domain/sign and relays a success response verbatim", async () => {
    const claim = { signature: "0xclaim", nonce: "1", deadline: "999" }
    const { url, server, seen } = await fakeClaimServer(200, claim)
    try {
      const result = await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)
      expect(seen.req?.method).toBe("POST")
      expect(seen.req?.url).toBe("/domain/sign")
      expect(seen.req?.headers["x-obsidion-bootstrap-signature"]).toBe(VALID.signature)
      // account-service keys its /domain/sign limiter on this; without it every campaign user
      // lands in one budget under this Lambda's egress address. It only believes the address when
      // the shared token comes with it, so both headers travel together or neither does.
      expect(seen.req?.headers["x-obsidion-viewer-ip"]).toBe(VALID.viewerAddress)
      expect(seen.req?.headers["x-obsidion-proxy-token"]).toBe(PROXY_TOKEN)
      expect(JSON.parse(seen.body ?? "")).toEqual({
        keyId: VALID.keyId,
        nameHash: VALID.nameHash,
        userAddress: VALID.userAddress,
      })
      expect(result.status).toBe(200)
      expect(result.body).toEqual(claim)
    } finally {
      server.close()
    }
  })

  it("relays a refusal's status, body, and Retry-After", async () => {
    const { url, server } = await fakeClaimServer(
      409,
      { error: "reserved", reason: "name_reserved" },
      { "retry-after": "5" },
    )
    try {
      const result = await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)
      expect(result.status).toBe(409)
      expect(result.body).toMatchObject({ reason: "name_reserved" })
      expect(result.retryAfterSec).toBe(5)
    } finally {
      server.close()
    }
  })

  it("relays the campaign fee waiver the claim server granted", async () => {
    const waiver = { signature: `0x${"c1".repeat(65)}`, nonce: "7", deadline: "1790000000" }
    const { url, server } = await fakeClaimServer(200, {
      signature: `0x${"ab".repeat(65)}`,
      nonce: "1",
      deadline: "1790000000",
      waiver,
    })
    try {
      const result = await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)
      expect(result.status).toBe(200)
      // The waiver reaches the client verbatim: Register.tsx reads its presence as "free".
      expect(result.body).toMatchObject({ waiver })
    } finally {
      server.close()
    }
  })

  it("answers a clean 503 (not a bare crash) when account-service is unreachable", async () => {
    // The proxy dials node:http, so unreachability must be real: an ephemeral port that just
    // closed is guaranteed dead, unlike a fixed port a local sandbox stack may be listening on.
    const { url, server } = await fakeClaimServer(200, {})
    await new Promise((resolve) => server.close(resolve))
    const result = await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)
    expect(result.status).toBe(503)
    expect(result.retryAfterSec).toBeGreaterThan(0)
  })
})

// account-service spreads `HttpError.details` into the body: `{ error, reason }`, not `{ details }`.
describe("refusal classifiers", () => {
  const refusal = (status: number, reason: string) =>
    new AccountServiceError(status, "refused", { error: "refused", reason })

  it("reads the top-level reason the claim server emits", () => {
    expect(isNameReserved(refusal(409, "name_reserved"))).toBe(true)
    expect(isNameBlocked(refusal(403, "name_blocked"))).toBe(true)
    expect(isTransientConflict(refusal(409, "claim_inflight"))).toBe(true)
  })

  it("never mistakes a transient 409 for a taken name", () => {
    expect(isNameReserved(refusal(409, "claim_conflict"))).toBe(false)
    expect(isNameReserved(new AccountServiceError(409, "refused", { error: "refused" }))).toBe(
      false,
    )
  })
})

describe("proxyPredictAccount", () => {
  const BOOTSTRAP = "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58"
  const ACCOUNT = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"

  it("rejects a malformed bootstrap address before dialing the claim server", async () => {
    const deps = { accountServiceUrl: "http://127.0.0.1:1" }
    expect((await proxyPredictAccount(deps, { bootstrap: "0xshort" })).status).toBe(400)
    expect((await proxyPredictAccount(deps, { bootstrap: "" })).status).toBe(400)
  })

  it("relays the account the claim server predicts for the bootstrap", async () => {
    const { url, server, seen } = await fakeClaimServer(200, { account: ACCOUNT })
    try {
      const result = await proxyPredictAccount({ accountServiceUrl: url }, { bootstrap: BOOTSTRAP })
      expect(seen.req?.method).toBe("GET")
      expect(seen.req?.url).toBe(`/domain/account?bootstrap=${BOOTSTRAP}`)
      expect(result).toEqual({ status: 200, body: { account: ACCOUNT } })
    } finally {
      server.close()
    }
  })

  it("fails closed with a 503 when the claim server has no /domain/account", async () => {
    const { url, server } = await fakeClaimServer(404, { error: "not found" })
    try {
      const result = await proxyPredictAccount({ accountServiceUrl: url }, { bootstrap: BOOTSTRAP })
      expect(result.status).toBe(503)
      expect(result.body).toMatchObject({ error: expect.stringContaining("cannot predict") })
    } finally {
      server.close()
    }
  })

  it("answers a 503 when the claim server is unreachable", async () => {
    const { url, server } = await fakeClaimServer(200, {})
    await new Promise((resolve) => server.close(resolve))
    const result = await proxyPredictAccount({ accountServiceUrl: url }, { bootstrap: BOOTSTRAP })
    expect(result.status).toBe(503)
  })
})

describe("proxyCheckAvailability", () => {
  it("rejects names under 3 chars or mis-shaped before dialing the claim server", async () => {
    const deps = { ...DEPS, accountServiceUrl: "http://127.0.0.1:1" }
    for (const handle of ["a", "ab", "-abc", "abc-", "Abc", "a".repeat(31)]) {
      const result = await proxyCheckAvailability(deps, {
        handle,
        ensDomain: "oxidestaging.eth",
        viewerAddress: null,
      })
      expect(result.status, handle).toBe(400)
    }
  })
})

describe("account-service backoff", () => {
  it("retries /domain/available past a 5xx and relays the eventual answer", async () => {
    const { url, server, calls } = await flakyClaimServer([503, 200], { status: "available" })
    try {
      const result = await proxyCheckAvailability(
        { ...DEPS, accountServiceUrl: url },
        { handle: "joetest", ensDomain: "oxidestaging.eth", viewerAddress: null },
      )
      expect(result.status).toBe(200)
      expect(result.body).toEqual({ status: "available" })
      expect(calls()).toBe(2)
    } finally {
      server.close()
    }
  })

  it("never replays /domain/sign the service already answered", async () => {
    // Each processed call bumps a capped attempts counter on the claim row, so a retry here would
    // spend the caller's claim attempts on a request the service has already seen.
    const { url, server, calls } = await flakyClaimServer([503], { error: "unavailable" })
    try {
      const result = await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)
      expect(result.status).toBe(503)
      expect(calls()).toBe(1)
    } finally {
      server.close()
    }
  })

  it("does not retry a 429, so a rate-limited caller keeps its remaining budget", async () => {
    const { url, server, calls } = await flakyClaimServer([429], { error: "rate limited" })
    try {
      expect((await proxyReserveName({ ...DEPS, accountServiceUrl: url }, VALID)).status).toBe(429)
      expect(calls()).toBe(1)
      const availability = await proxyCheckAvailability(
        { ...DEPS, accountServiceUrl: url },
        { handle: "joetest", ensDomain: "oxidestaging.eth", viewerAddress: null },
      )
      expect(availability.status).toBe(429)
      expect(calls()).toBe(2)
    } finally {
      server.close()
    }
  })
})
