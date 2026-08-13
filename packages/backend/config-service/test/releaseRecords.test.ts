import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import { describe, expect, it } from "vitest"
import {
  assertReleaseComplete,
  type DeploymentRelease,
  type DynamoSender,
  parseDeploymentRelease,
  releaseDigest,
  type ReleaseIdentity,
  ReleaseStore,
} from "../src/releaseRecords.ts"

const SHA = "a".repeat(40)
const NOW = new Date("2026-08-13T12:00:00Z")
const AT = NOW.toISOString()
const field = (digit: string) => `0x${digit.repeat(64)}`

const IDENTITY: ReleaseIdentity = {
  sourceCommit: SHA,
  target: "staging",
  profileId: "staging",
  network: "testnet",
}

/** Enough DynamoDB to exercise the conditional create and the per-subtree updates. */
class MemoryDynamo implements DynamoSender {
  item?: DeploymentRelease
  async send(command: any): Promise<any> {
    const name = command.constructor.name
    const input = command.input
    if (name === "PutItemCommand") {
      if (this.item) throw Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" })
      this.item = parseDeploymentRelease(unmarshall(input.Item))
      return {}
    }
    if (name === "GetItemCommand") return { Item: this.item ? marshall(this.item) : undefined }
    if (name !== "UpdateItemCommand" || !this.item) throw new Error(`unsupported command ${name}`)
    const values = unmarshall(input.ExpressionAttributeValues)
    if (
      this.item.target !== values[":target"] ||
      this.item.profileId !== values[":profileId"] ||
      this.item.network !== values[":network"]
    ) {
      throw Object.assign(new Error("identity"), { name: "ConditionalCheckFailedException" })
    }
    if (input.UpdateExpression.includes("#plan")) this.item.plan = values[":plan"] as DeploymentRelease["plan"]
    else if (input.UpdateExpression.includes("components.infra")) {
      this.item.components.infra = values[":infra"] as DeploymentRelease["components"]["infra"]
    } else if (input.UpdateExpression.includes("components.backend.#service")) {
      this.item.components.backend[input.ExpressionAttributeNames["#service"]] = values[
        ":result"
      ] as DeploymentRelease["components"]["backend"][string]
    }
    this.item.updatedAt = values[":updatedAt"]
    return {}
  }
}

function completeRelease(overrides: Partial<DeploymentRelease> = {}): DeploymentRelease {
  return parseDeploymentRelease({
    ...IDENTITY,
    plan: { infra: true, backendServices: ["account-service"], contracts: ["adminAccount"] },
    components: {
      infra: { facts: { "services/account-service/url": "https://account.staging.zk.money" }, recordedAt: AT },
      backend: {
        "account-service": {
          imageTag: "account-service-deadbeef",
          imageDigest: `sha256:${"b".repeat(64)}`,
          recordedAt: AT,
        },
      },
      contracts: { adminAccount: { address: field("2"), classId: field("3"), artifactHash: field("4"), recordedAt: AT } },
    },
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  })
}

function store() {
  const db = new MemoryDynamo()
  return { db, releases: new ReleaseStore("obsidion-staging-deployments", db, () => NOW) }
}

describe("parseDeploymentRelease", () => {
  it("rejects a row it cannot trust", () => {
    expect(() => parseDeploymentRelease({ ...completeRelease(), sourceCommit: "abc" })).toThrow()
    // A contract entry with neither an address nor a class says nothing about a deployment.
    const release = completeRelease()
    expect(() =>
      parseDeploymentRelease({
        ...release,
        components: { ...release.components, contracts: { orphan: { recordedAt: AT } } },
      }),
    ).toThrow()
  })

  it("normalizes the plan on the way in", () => {
    const release = completeRelease()
    const parsed = parseDeploymentRelease({
      ...release,
      plan: { infra: true, backendServices: ["b", "a", "b"], contracts: [" adminAccount "] },
    })
    expect(parsed.plan).toEqual({ infra: true, backendServices: ["a", "b"], contracts: ["adminAccount"] })
  })
})

describe("releaseDigest", () => {
  it("identifies the deployment, not the row: timestamps and key order do not move it", () => {
    const base = completeRelease()
    const later = parseDeploymentRelease({
      ...base,
      updatedAt: "2026-09-01T00:00:00Z",
      components: {
        ...base.components,
        infra: { facts: base.components.infra!.facts, recordedAt: "2026-09-01T00:00:00Z" },
        contracts: {
          adminAccount: { ...base.components.contracts.adminAccount, recordedAt: "2026-09-01T00:00:00Z" },
        },
      },
    })
    expect(releaseDigest(later)).toBe(releaseDigest(base))

    const reordered = parseDeploymentRelease({
      ...base,
      components: {
        ...base.components,
        infra: {
          facts: { "services/zkmoney-api/url": "https://z", ...base.components.infra!.facts },
          recordedAt: AT,
        },
      },
    })
    const sameFactsOtherOrder = parseDeploymentRelease({
      ...base,
      components: {
        ...base.components,
        infra: {
          facts: { ...base.components.infra!.facts, "services/zkmoney-api/url": "https://z" },
          recordedAt: AT,
        },
      },
    })
    expect(releaseDigest(reordered)).toBe(releaseDigest(sameFactsOtherOrder))
  })

  it("refuses to digest a release with no declared plan", () => {
    expect(() => releaseDigest(completeRelease({ plan: undefined }))).toThrow(/no declared plan/)
  })
})

describe("assertReleaseComplete", () => {
  it("accepts a release whose every planned component reported", () => {
    expect(assertReleaseComplete(completeRelease()).sourceCommit).toBe(SHA)
  })

  it("names what is missing", () => {
    const base = completeRelease()
    expect(() => assertReleaseComplete({ ...base, components: { ...base.components, infra: undefined } })).toThrow(
      /infra facts missing/,
    )
    expect(() => assertReleaseComplete({ ...base, components: { ...base.components, backend: {} } })).toThrow(
      /account-service/,
    )
    expect(() => assertReleaseComplete({ ...base, components: { ...base.components, contracts: {} } })).toThrow(
      /adminAccount/,
    )
  })
})

describe("ReleaseStore", () => {
  it("creates the item once and lets independent writers accumulate into it", async () => {
    const { db, releases } = store()
    await releases.declarePlan(IDENTITY, { infra: true, backendServices: [], contracts: [] })
    await releases.recordInfra(IDENTITY, { "services/account-service/url": "https://account" })

    expect(db.item?.plan).toEqual({ infra: true, backendServices: [], contracts: [] })
    expect(db.item?.components.infra?.facts).toEqual({ "services/account-service/url": "https://account" })
    expect(db.item?.createdAt).toBe(AT)
  })

  it("makes an identical plan a no-op and permits additive correction only", async () => {
    const { releases } = store()
    const plan = { infra: true, backendServices: ["account-service"], contracts: [] }
    expect(await releases.declarePlan(IDENTITY, plan)).toBe("created")
    expect(await releases.declarePlan(IDENTITY, plan)).toBe("unchanged")

    const grown = { ...plan, contracts: ["adminAccount"] }
    await expect(releases.declarePlan(IDENTITY, grown)).rejects.toThrow(/--correct-plan/)
    expect(await releases.declarePlan(IDENTITY, grown, true)).toBe("corrected")
    await expect(releases.declarePlan(IDENTITY, { ...plan, backendServices: [] }, true)).rejects.toThrow(
      /may not remove/,
    )
  })

  it("will not let a plan discard a component that already reported", async () => {
    const { releases } = store()
    await releases.declarePlan(IDENTITY, { infra: true, backendServices: [], contracts: [] })
    await releases.recordInfra(IDENTITY, { "services/account-service/url": "https://account" })
    await expect(
      releases.declarePlan(IDENTITY, { infra: false, backendServices: [], contracts: [] }, true),
    ).rejects.toThrow(/because infra facts are already recorded/)
  })

  it("rejects a second environment claiming the same commit", async () => {
    const { releases } = store()
    await releases.declarePlan(IDENTITY, { infra: true, backendServices: [], contracts: [] })
    await expect(
      releases.declarePlan({ ...IDENTITY, target: "prod", profileId: "mainnet", network: "mainnet" }, {
        infra: true,
        backendServices: [],
        contracts: [],
      }),
    ).rejects.toThrow(/identity mismatch/)
  })
})

describe("backend results", () => {
  const IMAGE = { imageTag: "account-service-deadbeef", imageDigest: `sha256:${"b".repeat(64)}` }

  it("records one service into its own subtree, leaving the others alone", async () => {
    const { db, releases } = store()
    await releases.declarePlan(IDENTITY, {
      infra: false,
      backendServices: ["account-service", "zkmoney-api"],
      contracts: [],
    })
    await releases.recordBackendService(IDENTITY, "account-service", IMAGE)

    expect(db.item?.components.backend["account-service"]).toEqual({ ...IMAGE, recordedAt: AT })
    // The second service has not rolled yet, so the release is still visibly incomplete.
    expect(db.item?.components.backend["zkmoney-api"]).toBeUndefined()
    expect(() => assertReleaseComplete(db.item!)).toThrow(/zkmoney-api/)
  })

  it("refuses to record a service nobody planned", async () => {
    const { releases } = store()
    await releases.declarePlan(IDENTITY, { infra: false, backendServices: ["account-service"], contracts: [] })
    await expect(releases.recordBackendService(IDENTITY, "zkmoney-api", IMAGE)).rejects.toThrow(/not in the plan/)
  })

  it("fails a roll before it starts when the services were never planned", async () => {
    const { releases } = store()
    await releases.declarePlan(IDENTITY, { infra: false, backendServices: ["account-service"], contracts: [] })
    await releases.assertBackendPlanned(IDENTITY, ["account-service"])
    await expect(releases.assertBackendPlanned(IDENTITY, ["account-service", "zkmoney-api"])).rejects.toThrow(
      /not planned/,
    )
  })
})
