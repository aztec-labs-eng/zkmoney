/**
 * AddressScreeningService — client gate that calls Predicate directly.
 * Pins: disabled pass-through, compliant/blocked verdicts + the blocked copy,
 * the Predicate request shape, caching until the attestation expiry, and the
 * fail-open / fail-closed policy.
 */
import { describe, it, expect, vi } from "vitest"
import {
  AddressScreeningService,
  AddressScreeningBlockedError,
  SCREENING_BLOCKED_MESSAGE,
  isAddressScreeningBlockedError,
  type AddressScreeningConfig,
} from "../../../src/core/services/screening/AddressScreeningService"

const ADDRESS = "0xAAbbccDDeeFF00112233445566778899aAbbCcdd"

const ENABLED: AddressScreeningConfig = {
  apiKey: "test-key",
  verificationHash: "x-managed-policy-abc",
  chain: "ethereum-mainnet",
}

const nowSec = () => Math.floor(Date.now() / 1000)

/** A fetch stub returning one Predicate attestation. */
function attestationFetch(isCompliant: boolean, expirationSec: number, init: { ok?: boolean; status?: number } = {}) {
  return vi.fn(async () => ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => ({ is_compliant: isCompliant, attestation: { expiration: expirationSec } }),
  })) as unknown as typeof fetch
}

describe("AddressScreeningService", () => {
  it("is disabled and passes every address when unconfigured", async () => {
    const svc = new AddressScreeningService({})
    expect(svc.isEnabled()).toBe(false)
    expect(await svc.screen(ADDRESS)).toMatchObject({ compliant: true, source: "disabled" })
    await expect(svc.assertCompliant(ADDRESS)).resolves.toBeUndefined()
  })

  it("is disabled when any of key / hash / chain is missing", () => {
    expect(new AddressScreeningService({ apiKey: "k", verificationHash: "h" }).isEnabled()).toBe(false)
    expect(new AddressScreeningService({ apiKey: "k", chain: "ethereum-mainnet" }).isEnabled()).toBe(false)
    expect(new AddressScreeningService(ENABLED).isEnabled()).toBe(true)
  })

  it("returns compliant for a clean address", async () => {
    const fetchImpl = attestationFetch(true, nowSec() + 3600)
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    expect((await svc.screen(ADDRESS)).compliant).toBe(true)
    await expect(svc.assertCompliant(ADDRESS)).resolves.toBeUndefined()
  })

  it("blocks a flagged address with the product copy", async () => {
    const fetchImpl = attestationFetch(false, nowSec() + 3600)
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    expect((await svc.screen(ADDRESS)).compliant).toBe(false)
    await expect(svc.assertCompliant(ADDRESS)).rejects.toThrow(SCREENING_BLOCKED_MESSAGE)
    await expect(svc.assertCompliant(ADDRESS)).rejects.toBeInstanceOf(AddressScreeningBlockedError)
  })

  it("POSTs the api key, verification hash, address, and chain to Predicate", async () => {
    const fetchImpl = attestationFetch(true, nowSec() + 3600)
    await new AddressScreeningService({ ...ENABLED, fetchImpl }).screen(ADDRESS)
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe("https://api.predicate.io/v2/attestation")
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("test-key")
    expect(JSON.parse(init.body as string)).toEqual({
      verification_hash: "x-managed-policy-abc",
      from: ADDRESS,
      chain: "ethereum-mainnet",
    })
  })

  it("converts the unix-second expiry to ms", async () => {
    const expSec = nowSec() + 3600
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl: attestationFetch(true, expSec) })
    expect((await svc.screen(ADDRESS)).expiresAt).toBe(expSec * 1000)
  })

  it("caches a verdict until the attestation expires", async () => {
    let clock = 1_000_000
    const fetchImpl = attestationFetch(true, Math.floor(clock / 1000) + 3600)
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl, now: () => clock })

    expect((await svc.screen(ADDRESS)).source).toBe("attestation")
    clock += 1_000
    expect((await svc.screen(ADDRESS)).source).toBe("cache")
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("re-queries once the cached attestation has expired", async () => {
    let clock = 1_000_000
    const fetchImpl = attestationFetch(true, Math.floor(clock / 1000)) // expires ~now
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl, now: () => clock })

    await svc.screen(ADDRESS)
    clock += 3_600_000 // past expiry
    await svc.screen(ADDRESS)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("normalizes case for the cache key", async () => {
    const fetchImpl = attestationFetch(true, nowSec() + 3600)
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    await svc.screen(ADDRESS)
    await svc.screen(ADDRESS.toLowerCase())
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("fails closed (blocks) on a Predicate error by default", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down")
    }) as unknown as typeof fetch
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    expect(await svc.screen(ADDRESS)).toMatchObject({ compliant: false, source: "fail-closed" })
    await expect(svc.assertCompliant(ADDRESS)).rejects.toThrow(SCREENING_BLOCKED_MESSAGE)
  })

  it("fails open (allows) on a Predicate error when configured", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("timeout")
    }) as unknown as typeof fetch
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl, failMode: "open" })
    expect(await svc.screen(ADDRESS)).toMatchObject({ compliant: true, source: "fail-open" })
  })

  it("does not cache failures — a later attempt can recover", async () => {
    let up = false
    const fetchImpl = vi.fn(async () => {
      if (!up) throw new Error("down")
      return { ok: true, status: 200, json: async () => ({ is_compliant: true, attestation: { expiration: nowSec() + 60 } }) }
    }) as unknown as typeof fetch
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })

    expect((await svc.screen(ADDRESS)).source).toBe("fail-closed")
    up = true
    expect((await svc.screen(ADDRESS)).compliant).toBe(true)
  })

  it("fails closed on a non-ok response", async () => {
    const fetchImpl = attestationFetch(true, nowSec() + 3600, { ok: false, status: 500 })
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    expect((await svc.screen(ADDRESS)).compliant).toBe(false)
  })

  it("rejects a malformed address before hitting the network", async () => {
    const fetchImpl = attestationFetch(true, nowSec() + 3600)
    const svc = new AddressScreeningService({ ...ENABLED, fetchImpl })
    await expect(svc.screen("not-an-address")).rejects.toBeInstanceOf(TypeError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("exposes a blocked-error type guard", () => {
    expect(isAddressScreeningBlockedError(new AddressScreeningBlockedError(ADDRESS))).toBe(true)
    expect(isAddressScreeningBlockedError(new Error("x"))).toBe(false)
  })
})
