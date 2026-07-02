import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { AsnSerializer } from "@peculiar/asn1-schema"
import { Certificate } from "@peculiar/asn1-x509"
import {
  extractSerialNumber,
  checkCertificateRevocation,
  checkCertificateChainRevocation,
  findRevokedCertificate,
  clearRevocationCache,
} from "../../src/attestation/certificateRevocation.js"
import { getCertBytes } from "./fixtures/certificates.js"

// Google's list mixes hex and decimal keys; the fake list exercises both.
const FAKE_REVOCATION_LIST = {
  entries: {
    "6681152659205225093": { status: "REVOKED", reason: "KEY_COMPROMISE" },
    "17471682139930361099": { status: "REVOKED", reason: "SOFTWARE_FLAW" },
    "13063048137843225758": { status: "REVOKED", reason: "KEY_COMPROMISE" },
    "deadbeefcafe4242": { status: "REVOKED", reason: "KEY_COMPROMISE" },
  },
}

function createTestCert(serialNumberHex: string): Uint8Array {
  const cert = new Certificate()
  const hex = serialNumberHex.length % 2 ? "0" + serialNumberHex : serialNumberHex
  cert.tbsCertificate.serialNumber = new Uint8Array(Buffer.from(hex, "hex")).buffer
  return new Uint8Array(AsnSerializer.serialize(cert))
}

const fetchMock = vi.fn()

beforeEach(() => {
  clearRevocationCache()
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true, json: async () => FAKE_REVOCATION_LIST })
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("extractSerialNumber", () => {
  it("extracts hex and decimal representations", () => {
    const { hex, decimal } = extractSerialNumber(getCertBytes(0))
    expect(hex).toBe("01")
    expect(decimal).toBe("1")
  })

  it("extracts large serial numbers", () => {
    const { hex, decimal } = extractSerialNumber(getCertBytes(1))
    expect(hex).toBe("00b970a48da33c874a5149a2efa0ce644f")
    expect(decimal).toBe("246492054005230481607268614529327457359")
  })

  it("throws for invalid certificate data", () => {
    expect(() => extractSerialNumber(new Uint8Array([1, 2, 3, 4, 5]))).toThrow(
      "Failed to extract certificate serial number",
    )
  })
})

describe("checkCertificateRevocation", () => {
  it("matches a serial listed in decimal", async () => {
    const serialHex = BigInt("6681152659205225093").toString(16)
    const result = await checkCertificateRevocation(createTestCert(serialHex))
    expect(result.isRevoked).toBe(true)
    expect(result.status).toBe("REVOKED")
    expect(result.reason).toBe("KEY_COMPROMISE")
  })

  it("matches a serial listed in hex", async () => {
    const result = await checkCertificateRevocation(createTestCert("deadbeefcafe4242"))
    expect(result.isRevoked).toBe(true)
    expect(result.reason).toBe("KEY_COMPROMISE")
  })

  it("reports different revocation reasons", async () => {
    const serialHex = BigInt("17471682139930361099").toString(16)
    const result = await checkCertificateRevocation(createTestCert(serialHex))
    expect(result.isRevoked).toBe(true)
    expect(result.reason).toBe("SOFTWARE_FLAW")
  })

  it("passes unlisted serials", async () => {
    const result = await checkCertificateRevocation(getCertBytes(0))
    expect(result.isRevoked).toBe(false)
  })

  it("throws for invalid certificates", async () => {
    await expect(checkCertificateRevocation(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "Failed to check certificate revocation status",
    )
  })
})

describe("revocation list caching", () => {
  it("fetches once and serves subsequent checks from cache within the TTL", async () => {
    await checkCertificateRevocation(getCertBytes(0))
    await checkCertificateRevocation(getCertBytes(1))
    await checkCertificateRevocation(getCertBytes(2))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("re-fetches after the TTL expires", async () => {
    vi.useFakeTimers()
    await checkCertificateRevocation(getCertBytes(0))
    vi.advanceTimersByTime(61_000)
    await checkCertificateRevocation(getCertBytes(0))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("falls back to the stale cache when the refresh fetch fails", async () => {
    vi.useFakeTimers()
    await checkCertificateRevocation(getCertBytes(0))
    vi.advanceTimersByTime(61_000)
    fetchMock.mockRejectedValue(new Error("network down"))
    const serialHex = BigInt("6681152659205225093").toString(16)
    const result = await checkCertificateRevocation(createTestCert(serialHex))
    expect(result.isRevoked).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("throws when the fetch fails and no cache exists", async () => {
    fetchMock.mockRejectedValue(new Error("network down"))
    await expect(checkCertificateRevocation(getCertBytes(0))).rejects.toThrow(
      "Failed to check certificate revocation status",
    )
  })
})

describe("checkCertificateChainRevocation", () => {
  it("checks every certificate in the chain", async () => {
    const chain = [0, 1, 2, 3, 4].map(getCertBytes)
    const results = await checkCertificateChainRevocation(chain)
    expect(results).toHaveLength(5)
    expect(results.every((r) => !r.isRevoked)).toBe(true)
  })

  it("flags a revoked certificate in the chain", async () => {
    const revoked = createTestCert(BigInt("13063048137843225758").toString(16))
    const chain = [getCertBytes(0), getCertBytes(1), getCertBytes(2), getCertBytes(3), revoked]
    const results = await checkCertificateChainRevocation(chain)
    expect(results.map((r) => r.isRevoked)).toEqual([false, false, false, false, true])
  })

  it("handles empty and single-cert chains", async () => {
    expect(await checkCertificateChainRevocation([])).toHaveLength(0)
    const single = await checkCertificateChainRevocation([getCertBytes(0)])
    expect(single).toHaveLength(1)
    expect(single[0].isRevoked).toBe(false)
  })
})

describe("findRevokedCertificate", () => {
  it("returns the revoked certificate with its reason", async () => {
    const revoked = createTestCert(BigInt("17471682139930361099").toString(16))
    const chain = [getCertBytes(0), getCertBytes(1), revoked, getCertBytes(3), getCertBytes(4)]
    const result = await findRevokedCertificate(chain)
    expect(result?.isRevoked).toBe(true)
    expect(result?.reason).toBe("SOFTWARE_FLAW")
  })

  it("returns null when nothing is revoked", async () => {
    const result = await findRevokedCertificate([0, 1, 2, 3, 4].map(getCertBytes))
    expect(result).toBeNull()
  })

  it("finds a revoked cert among synthetic valid ones", async () => {
    const chain = [
      createTestCert("1234567812345678"),
      createTestCert(BigInt("6681152659205225093").toString(16)),
      createTestCert("8765432187654321"),
    ]
    const result = await findRevokedCertificate(chain)
    expect(result?.isRevoked).toBe(true)
  })
})
