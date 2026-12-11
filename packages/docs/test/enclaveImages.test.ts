import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { OxideManifestValidationError } from "@obsidion/core/oxide"
import { resolveTarget } from "@obsidion/deployctl/target"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ENCLAVE_SOURCES,
  type EnclaveSources,
  MAINNET_SOURCES,
  TESTNET_SOURCES,
  buildRows,
  loadImageRows,
  parseDeployments,
  parseImageList,
  parsePcr0,
  parsePin,
  sourcesFor,
} from "../src/enclaveImages"

const SHA_A = "a".repeat(64)
const SHA_B = "b".repeat(64)
const PCR_A = "1".repeat(96)
const PCR_B = "2".repeat(96)
const PCR_C = "3".repeat(96)
const PORTAL_OLD = "0x" + "4".repeat(40)
const PORTAL_NEW = "0xABCDEF" + "5".repeat(34)

// Each network's wallet profile, its oxide manifest and its public image list as they were on
// 2026-12-11, cut down to the fields the table reads.
type LiveNetwork = { profile: unknown; manifest: unknown; images: Record<string, string> }
const LIVE = JSON.parse(
  readFileSync(new URL("./fixtures/liveEnclaveSources.json", import.meta.url), "utf8"),
) as Record<EnclaveSources["network"], LiveNetwork>
const PROD_PCR0 =
  "4d28e5b10f51d67b1383f1cf738b567fe9e19efa6043d8470a5dad299d2e30c9e76e7493c0df7bb5e9c2cc2156348b73"
const PROD_REGISTRY = "0x8b705c3519169f29850d156574ec377b686bd9cd"
const PROD_PORTALS = [
  "0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042",
  "0x4a29C4b0ED569621f0B38Aa2EF7633A950207bDf",
  "0x2EbFEE284bABf94869FAC44BC85eDb3C34e536D8",
]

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

  it("reads the profile each network's wallet loads, of the generation its deploy resolves", () => {
    const root = fileURLToPath(new URL("../../..", import.meta.url))
    expect(MAINNET_SOURCES.profileUrl).toBe(resolveTarget(root, "prod").configProfileUrl)
    expect(TESTNET_SOURCES.profileUrl).toBe(resolveTarget(root, "staging").configProfileUrl)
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

  it.each([
    {
      refused: "a deployment with no bridges",
      deployments: [{ label: "a", pcr0: PROD_PCR0, bridges: [] }],
    },
    { refused: "an unknown schema", schemaVersion: "6", deployments: [] },
  ])("refuses $refused, as the wallet does", ({ schemaVersion = "5", deployments }) => {
    expect(() => parseDeployments({ schemaVersion, deployments })).toThrow(
      OxideManifestValidationError,
    )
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

describe("the live networks", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Serves the network's live documents where `sources` and the profile's pin point. */
  function serveLive(sources: EnclaveSources, images = LIVE[sources.network].images) {
    const live = { ...LIVE[sources.network], images }
    const manifestUrl = parsePin(live.profile)?.manifestUrl
    vi.stubGlobal("fetch", async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url === sources.profileUrl) return json(live.profile)
      if (url === manifestUrl) return json(live.manifest)
      if (url === `${sources.imagesUrl}/`) {
        return new Response(listXml(Object.keys(live.images)), { status: 200 })
      }
      const pcr0 =
        live.images[url.slice(sources.imagesUrl.length + 1, -"/measurements.json".length)]
      return pcr0 ? json({ Measurements: { PCR0: pcr0 } }) : new Response("", { status: 404 })
    })
  }

  it("reads a schema-5 deployment as one row with every bridge's portal and its TeeRegistry", () => {
    expect(parseDeployments(LIVE.mainnet.manifest)).toEqual([
      {
        label: "dep-v6",
        portal: PROD_PORTALS[0],
        pcr0: PROD_PCR0,
        portals: PROD_PORTALS,
        teeRegistry: PROD_REGISTRY,
      },
    ])
    expect(parseDeployments(LIVE.testnet.manifest).map((deployment) => deployment.label)).toEqual([
      "dep-v6b",
      "dep-v6",
    ])
  })

  it.each([
    { sources: MAINNET_SOURCES, label: "dep-v6", teeRegistry: PROD_REGISTRY },
    {
      sources: TESTNET_SOURCES,
      label: "dep-v6b",
      teeRegistry: "0x3622157cf45ee4fde027c3c6df8a864dd3df835f",
    },
  ])(
    "marks the one $sources.network deployment that holds the wallet's portal Current, with no other's image",
    async ({ sources, label, teeRegistry }) => {
      serveLive(sources)
      const rows = await loadImageRows(sources, new AbortController().signal)
      const current = rows.filter((row) => row.current)
      expect(
        current.map((row) => [row.deployment.label, row.pcr0, row.deployment.teeRegistry]),
      ).toEqual([[label, PROD_PCR0, teeRegistry]])
      expect(current[0].deployment.portals).toContain(
        parsePin(LIVE[sources.network].profile)?.portal,
      )
      // Neither public list holds a v6 image, so no row takes one.
      expect(rows.map((row) => row.eifSha256)).toEqual(rows.map(() => null))
    },
  )

  it("gives a deployment only the image its own PCR0 measures", async () => {
    const { deployments } = LIVE.testnet.manifest as {
      deployments: { label: string; pcr0: string }[]
    }
    const olderPcr0 = deployments.find((deployment) => deployment.label === "dep-v6")!.pcr0
    serveLive(TESTNET_SOURCES, { ...LIVE.testnet.images, [SHA_A]: olderPcr0 })
    const rows = await loadImageRows(TESTNET_SOURCES, new AbortController().signal)
    expect(rows.map((row) => [row.deployment.label, row.current, row.eifSha256])).toEqual([
      ["dep-v6b", true, null],
      ["dep-v6", false, SHA_A],
    ])
  })
})
