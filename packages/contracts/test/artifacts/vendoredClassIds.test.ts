/**
 * Vendored-artifact parity: every table key is the class id its artifact computes, so a build can
 * check a served class id against the table without a node read.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` additionally walks every retired deployment of `OXIDE_MANIFEST_URL`
 * (all entries but `OXIDE_PORTAL`) and requires its token and broadcaster classes to be vendored
 * or the current build's — the check that says staging's retired lanes are actually servable.
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import {
  CURRENT_INTERFACE_IDS,
  DEFAULT_CONTRACTS,
  SUPPORTED_INTERFACE_IDS,
} from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, migrationSources } from "@obsidion/core/oxide"
import { VENDORED_ARTIFACTS } from "../../src/artifacts/vendored/index.js"
import {
  getVendoredArtifact,
  registerVendoredArtifacts,
  resetVendoredArtifacts,
  vendoredVersions,
} from "../../src/services/vendoredArtifacts.js"
import { getHardcodedArtifact, getSipaBroadcasterArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"
const keys = Object.keys(VENDORED_ARTIFACTS)
const versions = JSON.parse(
  readFileSync(new URL("../../src/artifacts/vendored/versions.json", import.meta.url), "utf8"),
) as { classId: string; family: string; interfaceId: string }[]

describe("vendored artifacts", () => {
  beforeAll(() => {
    resetVendoredArtifacts()
    registerVendoredArtifacts(VENDORED_ARTIFACTS)
  })

  it("has a table keyed by lowercase class ids", () => {
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) expect(key).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("is generated from versions.json: same class ids, families and interfaces", () => {
    expect(keys.sort()).toEqual(versions.map((v) => v.classId.toLowerCase()).sort())
    for (const v of versions) {
      const entry = VENDORED_ARTIFACTS[v.classId.toLowerCase()]!
      expect([entry.family, entry.interfaceId], v.classId).toEqual([v.family, v.interfaceId])
    }
  })

  it("computes each entry's class id equal to its key", { timeout: 120_000 }, async () => {
    for (const key of keys) {
      const artifact = await getVendoredArtifact(key)!
      const cls = await getContractClassFromArtifact(artifact)
      expect(cls.id.toString(), key).toBe(key)
    }
  })

  it("declares only interface ids this build supports, none of them the current compile's class", async () => {
    for (const { classId, family, interfaceId } of vendoredVersions()) {
      expect(SUPPORTED_INTERFACE_IDS[family], classId).toContain(interfaceId)
    }
    const current = await Promise.all([
      getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
      getSipaBroadcasterArtifact(),
    ])
    for (const artifact of current) {
      const cls = await getContractClassFromArtifact(artifact)
      expect(keys, "current compile vendored twice").not.toContain(cls.id.toString())
    }
  })

  it("returns null for an unknown class id and caches a known one", async () => {
    expect(getVendoredArtifact("0x" + "f".repeat(64))).toBeNull()
    const first = getVendoredArtifact(keys[0]!)
    expect(getVendoredArtifact(keys[0]!.toUpperCase().replace("0X", "0x"))).toBe(first)
    expect(vendoredVersions("oxideToken").map((v) => v.interfaceId)).toEqual(
      vendoredVersions("oxideToken").map(() => CURRENT_INTERFACE_IDS.oxideToken),
    )
  })

  it.runIf(verifyOnChain)(
    "covers the token and broadcaster class of every retired staging deployment",
    { timeout: 120_000 },
    async () => {
      const manifest = await (await fetch(process.env.OXIDE_MANIFEST_URL!)).json()
      const pinned = extractPinnedOxideEnvTuple(manifest, {
        portal: process.env.OXIDE_PORTAL!,
      }).tuple
      const current = new Set(
        await Promise.all(
          [getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken), getSipaBroadcasterArtifact()].map(
            async (p) => (await getContractClassFromArtifact(await p)).id.toString(),
          ),
        ),
      )
      for (const retired of migrationSources(manifest, pinned)) {
        for (const field of ["l2Token", "l2SipaBroadcaster"] as const) {
          const { classId } = await liveInstanceClassId(field, retired.portal)
          expect(
            current.has(classId) || keys.includes(classId.toLowerCase()),
            `${retired.version} ${field} class ${classId}`,
          ).toBe(true)
        }
      }
    },
  )
})

describe("getVendoredArtifact retry after rejection", () => {
  const key = "0x" + "1".repeat(64)
  const realEntry = VENDORED_ARTIFACTS[keys[0]!]!
  let attempts = 0

  beforeAll(() => {
    resetVendoredArtifacts()
    registerVendoredArtifacts(VENDORED_ARTIFACTS)
    registerVendoredArtifacts({
      [key]: {
        family: realEntry.family,
        interfaceId: realEntry.interfaceId,
        load: () => {
          attempts++
          return attempts === 1 ? Promise.reject(new Error("network blip")) : realEntry.load()
        },
      },
    })
  })

  afterAll(() => {
    resetVendoredArtifacts()
    registerVendoredArtifacts(VENDORED_ARTIFACTS)
  })

  it("does not cache a rejected load; the next call retries", async () => {
    await expect(getVendoredArtifact(key)).rejects.toThrow("network blip")
    await expect(getVendoredArtifact(key)).resolves.toBeDefined()
    expect(attempts).toBe(2)
  })
})
