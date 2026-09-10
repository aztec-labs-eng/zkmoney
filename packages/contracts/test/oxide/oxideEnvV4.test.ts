import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  OxideManifestValidationError,
  extractPinnedOxideEnvTuple,
  migrationSources,
  parseDeployment,
  pinnedEntryPolicy,
  selectDeployment,
} from "@obsidion/core/oxide"
import { Network } from "@obsidion/core/constants"

const here = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(resolve(here, "fixtures/manifest.v4.json"), "utf8"))
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const entry = (label: string) =>
  fixture.deployments.find((d: { label: string }) => d.label === label)
const V1 = entry("v1")
const V2 = entry("v2")

describe("selectDeployment", () => {
  it("finds the entry by lowercase portal", () => {
    expect(selectDeployment(fixture, { portal: V1.portal.toLowerCase() }).label).toBe("v1")
    expect(
      selectDeployment(fixture, { portal: V2.portal.toUpperCase().replace("0X", "0x") }).label,
    ).toBe("v2")
  })

  it("names the pinned portal and every available portal when absent", () => {
    const pin = "0x0000000000000000000000000000000000000001"
    expect(() => selectDeployment(fixture, { portal: pin })).toThrow(OxideManifestValidationError)
    expect(() => selectDeployment(fixture, { portal: pin })).toThrow(
      new RegExp(`${pin}.*${V1.portal}.*${V2.portal}`, "i"),
    )
  })

  it("refuses a v3 document and a malformed envelope", () => {
    const v3 = { schemaVersion: "3", shared: {}, versions: {} }
    expect(() => selectDeployment(v3, { portal: V1.portal })).toThrow(/schemaVersion/)
    expect(() => selectDeployment({ schemaVersion: "4" }, { portal: V1.portal })).toThrow(
      /deployments/,
    )
    expect(() =>
      selectDeployment({ schemaVersion: "4", deployments: [null] }, { portal: V1.portal }),
    ).toThrow(/deployments\[0\]/)
  })
})

describe("parseDeployment", () => {
  it("maps an entry onto the tuple field for field", () => {
    const { tuple, timestampMs } = parseDeployment(V1)
    expect(timestampMs).toBe(Date.parse(V1.updatedAt))
    expect(Object.isFrozen(tuple)).toBe(true)
    expect(tuple).toEqual({
      version: "v1",
      gitSha: V1.gitSha,
      timestamp: V1.updatedAt,
      portal: V1.portal,
      token: V1.token,
      l2Token: V1.l2Token,
      enclaveUrl: V1.enclaveUrl,
      pcr0: V1.pcr0,
      rollupVersion: V1.rollupVersion,
      chainId: V1.chainId,
      certManager: V1.certManager,
      nitroValidator: V1.nitroValidator,
      registry: V1.nameRegistry,
      accountMetadataRegistry: V1.accountMetadataRegistry,
      accountFactory: V1.accountFactory,
      paymaster: V1.paymaster,
      entryPoint: V1.entryPoint,
      ensDomain: V1.ensDomain,
      sipaFactory: V1.sipaFactory,
      sipaResolver: V1.sipaResolver,
      resolverProofVerifier: V1.resolverProofVerifier,
      resolverGatewayUrl: V1.resolverGatewayUrl,
      pool: V1.pool,
      depositSIPAImplementation: V1.depositSIPAImplementation,
      registrationSIPAImplementation: V1.registrationSIPAImplementation,
      subsidyManager: V1.depositSubsidyManager,
      withdrawalSubsidyManager: V1.withdrawalSubsidyManager,
      l2SipaBroadcaster: V1.l2SipaBroadcaster,
      frozenNotesRefundVerifier: V1.frozenNotesRefundVerifier,
      frozenDepositRefundVerifier: V1.frozenDepositRefundVerifier,
      unprocessedDepositRefundVerifier: V1.unprocessedDepositRefundVerifier,
      frozenNotesRefundVkSha256: V1.frozenNotesRefundVkSha256,
      frozenDepositRefundVkSha256: V1.frozenDepositRefundVkSha256,
      swapEscrowFactory: V1.swapEscrowFactory,
      operationExecutor: V1.operationExecutor,
      fpcBeneficiary: V1.fpcBeneficiary,
      fpcBeneficiarySalt: V1.fpcBeneficiarySalt,
      contracts: V1.contracts,
    })
  })

  it("requires portal, token, l2Token, enclaveUrl, label, updatedAt, rollupVersion, chainId", () => {
    const drop = (key: string) => {
      const broken = clone(V1)
      delete broken[key]
      return () => parseDeployment(broken)
    }
    for (const key of [
      "portal",
      "token",
      "l2Token",
      "enclaveUrl",
      "label",
      "updatedAt",
      "rollupVersion",
      "chainId",
    ]) {
      expect(drop(key), key).toThrow(new RegExp(key))
    }
    expect(() => parseDeployment({ ...clone(V1), rollupVersion: "abc" })).toThrow(/rollupVersion/)
    expect(() => parseDeployment({ ...clone(V1), chainId: "0" })).toThrow(/chainId/)
    expect(() => parseDeployment({ ...clone(V1), updatedAt: "yesterday" })).toThrow(/updatedAt/)
  })
})

describe("migrationSources", () => {
  it("returns every other entry on the pinned rollup", () => {
    const pinned = parseDeployment(V2).tuple
    expect(migrationSources(fixture, pinned).map((t) => t.version)).toEqual(["v1"])
  })

  it("never returns the pinned portal, compared lowercase", () => {
    const pinned = {
      ...parseDeployment(V1).tuple,
      portal: V1.portal.toUpperCase().replace("0X", "0x"),
    }
    expect(migrationSources(fixture, pinned).map((t) => t.portal)).toEqual([V2.portal])
  })

  it("throws on a malformed known-schema entry instead of dropping it", () => {
    const broken = clone(fixture)
    broken.deployments[0].rollupVersion = "not-a-number"
    expect(() => migrationSources(broken, parseDeployment(V2).tuple)).toThrow(/rollupVersion/)
  })
})

describe("extractPinnedOxideEnvTuple", () => {
  it("reads the entry the profile's portal pins", () => {
    const profile = { manifestUrl: "https://m.example/staging.v4.json", portal: V1.portal }
    expect(extractPinnedOxideEnvTuple(fixture, profile).tuple.version).toBe("v1")
  })

  it("applies the mainnet parity gate to the pinned entry", () => {
    const profile = { manifestUrl: "https://m.example/prod.v4.json", portal: V1.portal }
    expect(() =>
      extractPinnedOxideEnvTuple(fixture, profile, {
        requireProdSchema: true,
        expectedGitSha: "0".repeat(40),
      }),
    ).toThrow(/gitSha/)
  })
})

describe("duplicate deployments", () => {
  it("refuses two entries with one portal, compared lowercase, through the pinned read", () => {
    const twice = clone(fixture)
    twice.deployments.push({ ...clone(V1), portal: V1.portal.toUpperCase().replace("0X", "0x") })
    const profile = { manifestUrl: "https://m.example/staging.v4.json", portal: V2.portal }
    expect(() => extractPinnedOxideEnvTuple(twice, profile)).toThrow(/share portal/)
  })

  it("refuses two entries with one label through migrationSources", () => {
    const twice = clone(fixture)
    twice.deployments.push({ ...clone(V2), portal: "0x" + "7".repeat(40), label: V1.label })
    expect(() => migrationSources(twice, parseDeployment(V2).tuple)).toThrow(/share label v1/)
  })
})

describe("pinnedEntryPolicy", () => {
  it("gates the pinned entry on mainnet only", () => {
    expect(pinnedEntryPolicy({ network: Network.MAINNET, expectedGitSha: "a".repeat(40) })).toEqual(
      {
        requireProdSchema: true,
        expectedGitSha: "a".repeat(40),
      },
    )
    expect(
      pinnedEntryPolicy({ network: Network.TESTNET, expectedGitSha: "a".repeat(40) }),
    ).toBeUndefined()
    expect(pinnedEntryPolicy({ network: Network.SANDBOX })).toBeUndefined()
  })
})

describe("declared contracts", () => {
  it("maps each contract's class and interface ids onto tuple.contracts", () => {
    const { tuple } = parseDeployment(V1)
    expect(tuple.contracts).toEqual({
      l2Token: V1.contracts.l2Token,
      l2SipaBroadcaster: V1.contracts.l2SipaBroadcaster,
    })
  })

  it("leaves contracts undefined on an entry without the block", () => {
    expect(parseDeployment(V2).tuple.contracts).toBeUndefined()
  })

  it("drops a contract missing either id and keeps its sibling", () => {
    const broken = clone(V1)
    delete broken.contracts.l2Token.interfaceId
    broken.contracts.l2SipaBroadcaster.classId = 7
    broken.contracts.other = "not a record"
    expect(parseDeployment(broken).tuple.contracts).toEqual({})
    const half = clone(V1)
    delete half.contracts.l2Token.interfaceId
    expect(parseDeployment(half).tuple.contracts).toEqual({
      l2SipaBroadcaster: V1.contracts.l2SipaBroadcaster,
    })
  })

  it("carries the block through migrationSources for retired entries", () => {
    const [retired] = migrationSources(fixture, parseDeployment(V2).tuple)
    expect(retired.contracts?.l2Token.interfaceId).toBe("oxide-token-v1")
  })
})
