import { afterEach, describe, expect, it, vi } from "vitest"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import {
  AdmissionUnavailableError,
  lookupAdmission,
} from "../src/registration/admissionLookup"
import { admissionVerifyPreimage } from "../lib/admissionPreimage"

const signer = () => privateKeyToAccount(generatePrivateKey())

/** Records the verify body and answers with a scripted response. */
function stubVerify(responder: (body: Record<string, unknown>) => Response) {
  const seen: { body?: Record<string, unknown> } = {}
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      seen.body = JSON.parse(String(init?.body))
      return responder(seen.body!)
    }),
  )
  return seen
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

afterEach(() => vi.unstubAllGlobals())

describe("lookupAdmission", () => {
  it("signs the timestamped preimage for the key and reads a granted 200 as known", async () => {
    const account = signer()
    const seen = stubVerify(() => json({ status: "granted", queuePosition: null }, 200))
    expect(await lookupAdmission(account)).toBe("known")
    const { address, timestamp, signature } = seen.body as {
      address: string
      timestamp: number
      signature: `0x${string}`
    }
    expect(address).toBe(account.address)
    const { recoverMessageAddress } = await import("viem")
    expect(await recoverMessageAddress({ message: admissionVerifyPreimage(address, timestamp), signature })).toBe(
      account.address,
    )
  })

  it("reads a queued 200 as known", async () => {
    stubVerify(() => json({ status: "queued", queuePosition: 3 }, 200))
    expect(await lookupAdmission(signer())).toBe("known")
  })

  it("reads a 404 Unknown address as unknown", async () => {
    stubVerify(() => json({ statusCode: 404, statusMessage: "Unknown address" }, 404))
    expect(await lookupAdmission(signer())).toBe("unknown")
  })

  it("treats a 429, a 5xx, a stale-timestamp 401 and a malformed 200 as unavailable", async () => {
    for (const res of [
      json({}, 429),
      json({ statusMessage: "Internal Server Error" }, 500),
      json({ statusCode: 401, statusMessage: "Unauthorized" }, 401),
      json({ status: "elsewhere" }, 200),
      json({ statusCode: 404, statusMessage: "Not found" }, 404),
    ]) {
      stubVerify(() => res)
      await expect(lookupAdmission(signer())).rejects.toBeInstanceOf(AdmissionUnavailableError)
      vi.unstubAllGlobals()
    }
  })

  it("treats a network error as unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down") }))
    await expect(lookupAdmission(signer())).rejects.toBeInstanceOf(AdmissionUnavailableError)
  })

  it("aborts after the timeout and reads as unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_i: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          )
        }),
      ),
    )
    await expect(lookupAdmission(signer(), 5)).rejects.toBeInstanceOf(AdmissionUnavailableError)
  })
})
