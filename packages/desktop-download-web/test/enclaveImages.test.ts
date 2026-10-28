import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ENCLAVE_SOURCES,
  MAINNET_SOURCES,
  TESTNET_SOURCES,
  buildRows,
  loadImageRows,
  parseDeployments,
  parseImageList,
  parsePcr0,
  parsePin,
  sourcesFor,
} from "../src/docs/enclaveImages"

const SHA_A = "a".repeat(64)
const SHA_B = "b".repeat(64)
const PCR_A = "1".repeat(96)
const PCR_B = "2".repeat(96)
const PCR_C = "3".repeat(96)
const PORTAL_OLD = "0x" + "4".repeat(40)
const PORTAL_NEW = "0xABCDEF" + "5".repeat(34)

function listXml(shas: string[], next?: string): string {
  const prefixes = shas
    .map((sha) => `<CommonPrefixes><Prefix>artifacts/enclave/${sha}/</Prefix></CommonPrefixes>`)
    .join("")
  const truncation = next
    ? `<IsTruncated>true</IsTruncated><NextContinuationToken>${next}</NextContinuationToken>`
    : "<IsTruncated>false</IsTruncated>"
  return `<ListBucketResult><Prefix>artifacts/enclave/</Prefix>${truncation}${prefixes}</ListBucketResult>`
}

describe("sources", () => {
  it("maps each network to its own profile and image list", () => {
    expect(sourcesFor("mainnet")).toBe(MAINNET_SOURCES)
    expect(sourcesFor("testnet")).toBe(TESTNET_SOURCES)
  })

  it("reads testnet in a build outside the production slot", () => {
    expect(ENCLAVE_SOURCES).toBe(TESTNET_SOURCES)
  })
})

describe("parseImageList", () => {
  it("takes one hash per image prefix and skips the list's own prefix", () => {
    expect(parseImageList(listXml([SHA_A, SHA_B]))).toEqual({ shas: [SHA_A, SHA_B], next: null })
  })

  it("returns the continuation token only for a truncated page", () => {
    expect(parseImageList(listXml([SHA_A], "tok/en=")).next).toBe("tok/en=")
  })
})

describe("parsePcr0", () => {
  it("reads a 48-byte PCR0 and lowercases it", () => {
    expect(parsePcr0({ Measurements: { PCR0: "A".repeat(96) } })).toBe("a".repeat(96))
  })

  it("refuses a missing or malformed PCR0", () => {
    expect(parsePcr0({})).toBeNull()
    expect(parsePcr0({ Measurements: { PCR0: "abc" } })).toBeNull()
    expect(parsePcr0(null)).toBeNull()
  })
})

describe("parsePin", () => {
  it("reads the oxide pin of the current version", () => {
    const profile = {
      current: "0.2.0",
      versions: {
        "0.1.0": { oxide: { manifestUrl: "https://old", portal: PORTAL_OLD } },
        "0.2.0": { oxide: { manifestUrl: "https://new", portal: PORTAL_NEW } },
      },
    }
    expect(parsePin(profile)).toEqual({ manifestUrl: "https://new", portal: PORTAL_NEW })
  })

  it("refuses a profile without a current oxide pin", () => {
    expect(parsePin({ current: "0.2.0", versions: {} })).toBeNull()
    expect(parsePin(null)).toBeNull()
  })
})

describe("parseDeployments", () => {
  it("keeps entries with a PCR0, newest first", () => {
    const manifest = {
      deployments: [
        { label: "v1", portal: PORTAL_OLD, pcr0: PCR_A.toUpperCase() },
        { label: "v2", portal: PORTAL_NEW, pcr0: "" },
        { label: "v3", portal: PORTAL_NEW, pcr0: PCR_B },
      ],
    }
    expect(parseDeployments(manifest)).toEqual([
      { label: "v3", portal: PORTAL_NEW, pcr0: PCR_B },
      { label: "v1", portal: PORTAL_OLD, pcr0: PCR_A },
    ])
  })
})

describe("buildRows", () => {
  const deployments = [
    { label: "v3", portal: PORTAL_NEW, pcr0: PCR_B },
    { label: "v1", portal: PORTAL_OLD, pcr0: PCR_C },
  ]
  const images = [
    { eifSha256: SHA_A, pcr0: PCR_A },
    { eifSha256: SHA_B, pcr0: PCR_B },
  ]

  it("gives one row per deployment, marks the pinned one, and leaves out unused images", () => {
    expect(buildRows(deployments, images, PORTAL_NEW.toLowerCase())).toEqual([
      { deployment: deployments[0], eifSha256: SHA_B, pcr0: PCR_B, current: true },
      { deployment: deployments[1], eifSha256: null, pcr0: PCR_C, current: false },
    ])
  })

  it("takes the first image when two share a PCR0", () => {
    const rows = buildRows(deployments.slice(0, 1), [{ eifSha256: SHA_A, pcr0: PCR_B }, ...images], PORTAL_NEW)
    expect(rows[0].eifSha256).toBe(SHA_A)
  })
})

describe("loadImageRows", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const profile = { current: "1", versions: { "1": { oxide: { manifestUrl: "https://manifest", portal: PORTAL_NEW } } } }
  const manifest = {
    deployments: [
      { label: "v1", portal: PORTAL_OLD, pcr0: PCR_A },
      { label: "v2", portal: PORTAL_NEW, pcr0: PCR_B },
    ],
  }

  function stubFetch(failing: string) {
    vi.stubGlobal("fetch", async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url === TESTNET_SOURCES.profileUrl) return json(profile)
      if (url === "https://manifest") return json(manifest)
      if (url === `${TESTNET_SOURCES.imagesUrl}/`) return new Response(listXml([SHA_A, SHA_B]), { status: 200 })
      if (url.includes(failing)) return new Response("", { status: 503 })
      const pcr0 = url.includes(SHA_A) ? PCR_A : PCR_B
      return json({ Measurements: { PCR0: pcr0 } })
    })
  }

  it("keeps the other rows when one image's measurements fail", async () => {
    stubFetch(SHA_A)
    const rows = await loadImageRows(TESTNET_SOURCES, new AbortController().signal)
    expect(rows.map((row) => [row.deployment.label, row.eifSha256, row.current])).toEqual([
      ["v2", SHA_B, true],
      ["v1", null, false],
    ])
  })

  it("still rejects when the load is aborted during a measurements fetch", async () => {
    const abort = new AbortController()
    stubFetch(SHA_A)
    const listed = globalThis.fetch
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith("measurements.json")) return listed(url)
      abort.abort()
      throw new DOMException("aborted", "AbortError")
    })
    await expect(loadImageRows(TESTNET_SOURCES, abort.signal)).rejects.toThrow("aborted")
  })
})
