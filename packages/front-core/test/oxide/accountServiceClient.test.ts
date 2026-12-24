import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"

import { sha256 } from "@aztec-labs/foundation/crypto/sha256"

import { WalletError } from "../../src/engine/errors"
import { createClock } from "../../src/engine/store/clock"
import {
  AccountServiceClient,
  BOOTSTRAP_SIGNATURE_HEADER,
  CLAIM_RETRY_BUDGET_MS,
  claimRefusalReason,
  DOMAIN_RESERVATION_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
  INVITE_PREIMAGE,
  isClaimConflict,
  PAST_USER_PREIMAGE,
  withClaimRetry,
} from "../../src/oxide/accountServiceClient"

describe("account-service preimage parity (pinned)", () => {
  // Pinned in BOTH this test and the account-service route test.
  it("the NameClaim preimage matches the pinned vector, lowercasing hex", () => {
    expect(DOMAIN_SIGN_PREIMAGE("0xAB", "0xCd", "0xEf")).toBe(
      "OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:0xab:0xcd:0xef",
    )
  })

  it("the reservation lookup preimage matches the pinned vector", () => {
    expect(
      DOMAIN_RESERVATION_PREIMAGE("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf", 1_789_500_000),
    ).toBe(
      "OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:0x7e5f4552091a69125d5dfcb7b8c2659029395bdf:1789500000",
    )
  })
})

describe("claim refusal classifiers", () => {
  const refusal = (status: number, reason: string) =>
    new WalletError("accountService.refused", "refused", {
      data: { status: String(status), error: "refused", reason },
    })

  it("names the one 409 no in-window retry can clear", () => {
    expect(claimRefusalReason(refusal(409, "claim_conflict"))).toBe("claim_conflict")
    expect(isClaimConflict(refusal(409, "claim_conflict"))).toBe(true)
    expect(isClaimConflict(refusal(409, "claim_inflight"))).toBe(false)
    expect(isClaimConflict(refusal(409, "claim_superseded"))).toBe(false)
    expect(isClaimConflict(refusal(409, "name_reserved"))).toBe(false)
    expect(isClaimConflict(refusal(503, "claim_conflict"))).toBe(false)
    expect(isClaimConflict(new Error("claim_conflict"))).toBe(false)
  })
})

describe("withClaimRetry", () => {
  const refusal = (status: number, reason: string, retryAfterSec?: number) =>
    new WalletError("accountService.refused", "refused", {
      data: {
        status: String(status),
        error: "refused",
        reason,
        ...(retryAfterSec === undefined ? {} : { retryAfterSec: String(retryAfterSec) }),
      },
    })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })
  afterEach(() => vi.useRealTimers())

  // The page's clocks on fake timers: the budget is spent by the waits the retry itself asks for, so
  // a test never waits and the attempt count is exactly what the budget pays for.
  const clocks = () => ({ now: () => Date.now(), seconds: createClock(1_000, () => Date.now()) })
  /** Lets every wait the retry asks for pass; observing it first keeps an early refusal handled. */
  const settle = async <T>(retry: Promise<T>): Promise<T> => {
    void Promise.allSettled([retry])
    await vi.advanceTimersByTimeAsync(2 * CLAIM_RETRY_BUDGET_MS)
    return retry
  }

  it("waits out a claim_conflict and returns the claim the retry wins", async () => {
    const clock = clocks()
    const onWait = vi.fn()
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(refusal(409, "claim_conflict"))
      .mockRejectedValueOnce(refusal(409, "claim_conflict"))
      .mockResolvedValueOnce("claim")

    expect(await settle(withClaimRetry(attempt, { ...clock, onWait }))).toBe("claim")
    expect(attempt).toHaveBeenCalledTimes(3)
    expect(onWait.mock.calls).toEqual([["claim_conflict"]])
  })

  it("waits out the other two self-clearing refusals", async () => {
    for (const reason of ["claim_inflight", "claim_superseded"]) {
      const attempt = vi
        .fn()
        .mockRejectedValueOnce(refusal(409, reason))
        .mockResolvedValueOnce("ok")
      expect(await settle(withClaimRetry(attempt, clocks()))).toBe("ok")
      expect(attempt).toHaveBeenCalledTimes(2)
    }
  })

  it("fails fast on every terminal refusal, spending no wait on it", async () => {
    const terminal = [
      refusal(409, "name_reserved"),
      refusal(403, "name_blocked"),
      refusal(429, "claim_attempts_exhausted", 600),
      refusal(409, "claim_nonce_taken"),
      new Error("network down"),
    ]
    for (const err of terminal) {
      const onWait = vi.fn()
      const attempt = vi.fn().mockRejectedValue(err)
      await expect(settle(withClaimRetry(attempt, { ...clocks(), onWait }))).rejects.toBe(err)
      expect(attempt).toHaveBeenCalledTimes(1)
      expect(onWait).not.toHaveBeenCalled()
    }
  })

  it("surfaces the refusal that outlasted the budget, so the caller can name the hold", async () => {
    const err = refusal(409, "claim_conflict")
    const attempt = vi.fn().mockRejectedValue(err)

    await expect(settle(withClaimRetry(attempt, clocks()))).rejects.toBe(err)
    // Backoff doubles from 400ms to a 6s cap, so the default budget buys a bounded handful.
    expect(attempt.mock.calls.length).toBeGreaterThan(4)
    expect(attempt.mock.calls.length).toBeLessThan(15)
  })

  it("never starts a wait it cannot finish inside the budget", async () => {
    const attempt = vi.fn().mockRejectedValue(refusal(409, "claim_inflight", 600))
    const onWait = vi.fn()

    await expect(settle(withClaimRetry(attempt, { ...clocks(), onWait }))).rejects.toMatchObject({
      data: { status: "409" },
    })
    expect(attempt).toHaveBeenCalledTimes(1)
    expect(onWait).not.toHaveBeenCalled()
  })
})

describe("AccountServiceClient HTTP", () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  const CLAIM = {
    nameHash: `0x${"11".repeat(32)}`,
    userAddress: "0x2222222222222222222222222222222222222222",
    nonce: `0x${"00".repeat(31)}07`,
  } as const

  it("reads availability from the open route, with no credential", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "reserved" }))
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    expect(await client.availableName(`0x${"ab".repeat(32)}`)).toBe("reserved")
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`https://acct.test/domain/available?nameHash=0x${"ab".repeat(32)}`)
    expect(init.method).toBe("GET")
    expect(init.headers).toBeUndefined()
  })

  it("keeps the blocklist flag when a name is also reserved", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "reserved", blocked: true }))
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    expect(await client.availableNameDetails(`0x${"ab".repeat(32)}`)).toEqual({
      status: "reserved",
      blocked: true,
    })
  })

  it("checks a grant in the POST body without putting the token in the URL", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ status: "blocked", blocked: true, grantValid: false, grantBound: true }),
    )
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    expect(await client.availableNameDetails(`0x${"ab".repeat(32)}`, "grant-token")).toEqual({
      status: "blocked",
      blocked: true,
      grantValid: false,
      grantBound: true,
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://acct.test/domain/available")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({
      nameHash: `0x${"ab".repeat(32)}`,
      grantToken: "grant-token",
    })
  })

  it("fails a read whose fetch rejected on its first try, leaving the retry to its reader", async () => {
    const down = new TypeError("network down")
    fetchMock.mockRejectedValueOnce(down).mockResolvedValueOnce(json({ status: "available" }))
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    await expect(client.availableName(`0x${"cd".repeat(32)}`)).rejects.toBe(down)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("sends a past-user grant once, because each send spends the proof", async () => {
    const down = new TypeError("network down")
    fetchMock
      .mockRejectedValueOnce(down)
      .mockResolvedValueOnce(json({ grantToken: "grant-token", expiresAt: 1 }))
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    await expect(
      client.pastUserGrant({
        proof: "0x01",
        publicInputs: ["0x02", "0x03", "0x04", "0x05"],
        nameHash: `0x${"ab".repeat(32)}`,
      }),
    ).rejects.toBe(down)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("never retries a 429 — the budget is spent by retrying, not by waiting", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "slow down" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "600" },
      }),
    )
    const client = new AccountServiceClient("https://acct.test", { readOnly: true })

    await expect(client.availableName(`0x${"ef".repeat(32)}`)).rejects.toMatchObject({
      code: "accountService.refused",
      data: { status: "429", retryAfterSec: "600" },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("never replays /domain/sign, which the service counts even when the reply is lost", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"))
    const client = new AccountServiceClient("https://acct.test", {
      testMode: true,
      now: () => Date.now(),
    })

    await expect(client.signDomain({ keyId: "k", ...CLAIM })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("surfaces a 409 as a refusal carrying the status and the body's error", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "name already registered" }, 409))
    const client = new AccountServiceClient("https://as.example.com", {
      testMode: true,
      now: () => Date.now(),
    })
    const err = await client.signDomain({ keyId: "k1", ...CLAIM }).catch((e) => e)
    expect(err).toMatchObject({
      code: "accountService.refused",
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      data: { status: "409", error: "name already registered" },
    })
  })

  it("binds a testMode golden ticket to the owner named before the proof", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "created" }))
    const client = new AccountServiceClient("https://acct.test", {
      testMode: true,
      now: () => Date.now(),
    })
    const owner = "0x2222222222222222222222222222222222222222" as Hex
    const nullifier = `0x${"33".repeat(32)}` as Hex
    const classIds: [Hex, Hex] = [`0x${"44".repeat(32)}`, `0x${"55".repeat(32)}`]

    await expect(
      client.redeemGoldenTicket({
        proof: "0xaa",
        root: `0x${"11".repeat(32)}`,
        blockNumber: 4,
        nullifier,
        owner,
        classIds,
      }),
    ).resolves.toEqual({ status: "created" })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://acct.test/domain/golden-ticket")
    expect(JSON.parse(init.body)).toMatchObject({ keyId: owner, owner, nullifier, classIds })
  })

  it("names a NameClaim with the bootstrap subject, and signs it over its nonce outside testMode", async () => {
    const subject = "0x3333333333333333333333333333333333333333"
    const signClientDataHash = vi.fn(async (_hash: Uint8Array) => "0xcred" as Hex)
    /** Asks for CLAIM and returns the credential header the request carried. */
    const credentialSent = async (testMode: boolean) => {
      fetchMock.mockResolvedValueOnce(json({ signature: "0xsig", nonce: "7", deadline: "9" }))
      const client = new AccountServiceClient("https://acct.test", {
        testMode,
        now: () => Date.now(),
        bootstrapProvider: { subject, signClientDataHash },
      })
      await client.signDomain(CLAIM)
      const [url, init] = fetchMock.mock.calls.at(-1)!
      expect(url).toBe("https://acct.test/domain/sign")
      expect(JSON.parse(init.body)).toEqual({ keyId: subject, ...CLAIM })
      return init.headers[BOOTSTRAP_SIGNATURE_HEADER]
    }

    // The testMode gate is a pass-through, so the request goes out unsigned.
    expect(await credentialSent(true)).toBeUndefined()
    expect(signClientDataHash).not.toHaveBeenCalled()

    expect(await credentialSent(false)).toBe("0xcred")
    const preimage = DOMAIN_SIGN_PREIMAGE(CLAIM.nameHash, CLAIM.userAddress, CLAIM.nonce)
    expect(signClientDataHash).toHaveBeenCalledWith(sha256(Buffer.from(preimage, "utf-8")))
  })

  it("claims a past user with the bootstrap key signing the proof's nullifier and owner", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "created" }))
    const subject = "0x2222222222222222222222222222222222222222"
    const signClientDataHash = vi.fn(async (_hash: Uint8Array) => "0xsig" as Hex)
    const client = new AccountServiceClient("https://acct.test", {
      bootstrapProvider: { subject, signClientDataHash },
      now: () => Date.now(),
    })
    const publicInputs = [
      `0x${"11".repeat(32)}`,
      `0x${"00".repeat(31)}01`,
      `0x${"00".repeat(12)}${subject.slice(2)}`,
      `0x${"33".repeat(32)}`,
    ] as [Hex, Hex, Hex, Hex]

    await expect(client.claimPastUser({ proof: "0xaa", publicInputs })).resolves.toEqual({
      status: "created",
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://acct.test/domain/eligibility/claim")
    expect(JSON.parse(init.body)).toEqual({ keyId: subject, proof: "0xaa", publicInputs })
    expect(init.headers[BOOTSTRAP_SIGNATURE_HEADER]).toBe("0xsig")
    const preimage = PAST_USER_PREIMAGE(publicInputs[3], publicInputs[2])
    expect(signClientDataHash).toHaveBeenCalledWith(sha256(Buffer.from(preimage, "utf-8")))
  })

  it("refuses to redeem a golden ticket with no bootstrap subject", async () => {
    const client = new AccountServiceClient("https://acct.test", {
      testMode: true,
      now: () => Date.now(),
    })
    await expect(
      client.redeemGoldenTicket({
        proof: "0xaa",
        root: `0x${"11".repeat(32)}`,
        blockNumber: 4,
        nullifier: `0x${"33".repeat(32)}`,
      }),
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    ).rejects.toThrow(/no bootstrap subject/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("AccountServiceClient.claimedNames", () => {
  const SUBJECT = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
  const H1 = `0x${"ab".repeat(32)}` as Hex
  const H2 = `0x${"cd".repeat(32)}` as Hex
  const fetchMock = vi.fn()
  const signClientDataHash = vi.fn(async (_hash: Uint8Array) => `0x${"ee".repeat(65)}` as Hex)
  const bootstrapProvider = { subject: SUBJECT, signClientDataHash }
  const client = (opts: { grantToken?: string } = {}) =>
    new AccountServiceClient("https://as.example.com", {
      bootstrapProvider,
      now: () => Date.now(),
      ...opts,
    })

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockReset()
    signClientDataHash.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

  /** Headers arrive at once; the body never finishes until the request is aborted. */
  const stalledBody = (status: number) => (_url: string, init: RequestInit) => {
    const body = new ReadableStream({
      start(controller) {
        init.signal?.addEventListener("abort", () =>
          controller.error(new DOMException("aborted", "AbortError")),
        )
      },
    })
    return Promise.resolve(new Response(body, { status }))
  }

  it("signs the timestamped preimage with the bootstrap key and returns the hashes", async () => {
    vi.useFakeTimers({ now: 1_789_500_000_000, toFake: ["Date"] })
    fetchMock.mockResolvedValueOnce(json({ nameHashes: [H1, H2] }))

    expect(await client({ grantToken: "tok" }).claimedNames({ timeoutMs: 15_000 })).toEqual([
      H1,
      H2,
    ])

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://as.example.com/domain/reservation")
    expect(init.method).toBe("POST")
    expect(init.headers[BOOTSTRAP_SIGNATURE_HEADER]).toBe(`0x${"ee".repeat(65)}`)
    // The grant token is only ever spent at /domain/sign.
    expect(JSON.parse(init.body)).toEqual({ keyId: SUBJECT, timestamp: 1_789_500_000 })
    expect(signClientDataHash).toHaveBeenCalledWith(
      sha256(Buffer.from(DOMAIN_RESERVATION_PREIMAGE(SUBJECT, 1_789_500_000), "utf-8")),
    )
  })

  it("returns an empty list as an answer", async () => {
    fetchMock.mockResolvedValueOnce(json({ nameHashes: [] }))
    expect(await client().claimedNames({ timeoutMs: 15_000 })).toEqual([])
  })

  it.each([401, 404, 429, 503])("refuses with the status on %i", async (status) => {
    fetchMock.mockResolvedValueOnce(json({ error: "no" }, status))
    const err = await client()
      .claimedNames({ timeoutMs: 15_000 })
      .catch((e) => e)
    expect(err).toMatchObject({ code: "accountService.refused", data: { status: String(status) } })
  })

  it.each([
    ["an empty object", {}],
    ["a string", { nameHashes: `0x${"ab".repeat(32)}` }],
    ["a short hash", { nameHashes: [H1, "0xabcd"] }],
    ["a non-hex hash", { nameHashes: [`0x${"zz".repeat(32)}`] }],
    ["null", null],
  ])("throws on %s", async (_label, body) => {
    fetchMock.mockResolvedValueOnce(json(body))
    await expect(client().claimedNames({ timeoutMs: 15_000 })).rejects.toThrow()
  })

  it("throws on a body that is not JSON", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }))
    await expect(client().claimedNames({ timeoutMs: 15_000 })).rejects.toThrow()
  })

  it.each([200, 503])(
    "ends a %i whose body stalls at the deadline with the timeout error",
    async (status) => {
      fetchMock.mockImplementationOnce(stalledBody(status))
      const err = await client()
        .claimedNames({ timeoutMs: 20 })
        .catch((e) => e)
      expect(err).toMatchObject({ code: "timeout" })
      expect(err.name).not.toBe("AbortError")
      expect(err.name).not.toBe("NotAllowedError")
    },
  )

  it("ends a request with no response at the deadline with the timeout error", async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    )
    await expect(client().claimedNames({ timeoutMs: 20 })).rejects.toMatchObject({
      code: "timeout",
    })
  })

  it("sends a request on every call", async () => {
    fetchMock.mockImplementation(async () => json({ nameHashes: [H1] }))
    await client().claimedNames({ timeoutMs: 15_000 })
    await client().claimedNames({ timeoutMs: 15_000 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("never retries a rejected request", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"))
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    await expect(client().claimedNames({ timeoutMs: 15_000 })).rejects.toThrow("network down")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("refuses on a read-only client", async () => {
    const readOnly = new AccountServiceClient("https://as.example.com", { readOnly: true })
    await expect(readOnly.claimedNames({ timeoutMs: 15_000 })).rejects.toMatchObject({
      code: "invariant",
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("sends the synthetic keyId unsigned in test mode", async () => {
    fetchMock.mockResolvedValueOnce(json({ nameHashes: [H1] }))
    const testClient = new AccountServiceClient("https://as.example.com", {
      testMode: true,
      now: () => Date.now(),
    })
    await testClient.claimedNames({ timeoutMs: 15_000, keyId: "k" })
    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers[BOOTSTRAP_SIGNATURE_HEADER]).toBeUndefined()
    expect(JSON.parse(init.body).keyId).toBe("k")
  })
})

describe("AccountServiceClient invites", () => {
  const SUBJECT = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
  const SIG = `0x${"ee".repeat(65)}` as Hex
  const fetchMock = vi.fn()
  const signClientDataHash = vi.fn(async (_hash: Uint8Array) => SIG)
  const client = () =>
    new AccountServiceClient("https://as.example.com", {
      bootstrapProvider: { subject: SUBJECT, signClientDataHash },
      now: () => Date.now(),
    })
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock)
    vi.useFakeTimers({ now: 1_789_500_000_000, toFake: ["Date"] })
    fetchMock.mockReset()
    signClientDataHash.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const signed = (route: "CODE" | "ATTRIBUTE" | "STATUS", code?: string) =>
    expect(signClientDataHash).toHaveBeenCalledWith(
      sha256(Buffer.from(INVITE_PREIMAGE(route, SUBJECT, 1_789_500_000, code), "utf-8")),
    )

  it("builds the invite preimage", () => {
    expect(INVITE_PREIMAGE("ATTRIBUTE", "0xAB", 7, "k7q2m9x")).toBe(
      "OBSIDION_ACCT_AUTH_V1:INVITE_ATTRIBUTE:0xab:7:k7q2m9x",
    )
    expect(INVITE_PREIMAGE("CODE", "0xab", 7)).toBe("OBSIDION_ACCT_AUTH_V1:INVITE_CODE:0xab:7:")
  })

  it("reads the caller's code with a signed GET", async () => {
    fetchMock.mockResolvedValueOnce(json({ code: "k7q2m9x" }))
    expect(await client().inviteCode()).toBe("k7q2m9x")
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`https://as.example.com/domain/invite?keyId=${SUBJECT}&timestamp=1789500000`)
    expect(init.headers[BOOTSTRAP_SIGNATURE_HEADER]).toBe(SIG)
    signed("CODE")
  })

  it("rejects a reply without a code", async () => {
    fetchMock.mockResolvedValueOnce(json({}))
    await expect(client().inviteCode()).rejects.toThrow("malformed")
  })

  it("reads the referral status with a signed GET", async () => {
    fetchMock.mockResolvedValueOnce(json({ pending: 1, credited: 0 }))
    expect(await client().inviteStatus()).toEqual({ pending: 1, credited: 0 })
    expect(fetchMock.mock.calls[0][0]).toContain("/domain/invite/status?")
    signed("STATUS")
  })

  it("attributes a signup to a code with a signed POST", async () => {
    fetchMock.mockResolvedValueOnce(json({}))
    await client().attributeInvite("k7q2m9x")
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://as.example.com/domain/invite/attribute")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({
      keyId: SUBJECT,
      timestamp: 1_789_500_000,
      code: "k7q2m9x",
    })
    signed("ATTRIBUTE", "k7q2m9x")
  })

  it("refuses without a bootstrap key", async () => {
    const unsigned = new AccountServiceClient("https://as.example.com", {
      testMode: true,
      now: () => Date.now(),
    })
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    await expect(unsigned.inviteStatus()).rejects.toThrow("needs a bootstrap provider")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
