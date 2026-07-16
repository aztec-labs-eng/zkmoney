import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import {
  CONFIG_SCHEMA_VERSION,
  ConfigValidationError,
  parseConfigDocument,
  parseConfigEntry,
  pointerKey,
  pointerUrl,
  snapshotKey,
  snapshotUrl,
} from "../src/schema/index.js"

const entryFixture = () =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL("./fixtures/staging-entry.json", import.meta.url)), "utf8"),
  ) as Record<string, unknown>

const documentFixture = () => ({
  ...entryFixture(),
  schemaVersion: CONFIG_SCHEMA_VERSION,
  sequence: 3,
  publishedAt: "2026-07-15T00:00:00.000Z",
})

describe("parseConfigEntry", () => {
  it("accepts the staging fixture", () => {
    const entry = parseConfigEntry(entryFixture())
    expect(entry.env).toBe("staging")
    expect(entry.l1).toEqual({ chainId: "11155111", network: "sepolia" })
    expect(entry.profiles.v4?.oxide?.version).toBe("v4")
    expect(entry.profiles.v4?.l2Contracts.adminAccount?.address).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("ignores unknown fields (tolerant reader)", () => {
    const raw = entryFixture()
    raw.futureField = { anything: true }
    ;(raw.profiles as Record<string, Record<string, unknown>>).v4.futureProfileField = 1
    const entry = parseConfigEntry(raw)
    expect("futureField" in entry).toBe(false)
    expect("futureProfileField" in entry.profiles.v4!).toBe(false)
  })

  it("accepts a null oxide reference", () => {
    const raw = entryFixture()
    ;(raw.profiles as Record<string, Record<string, unknown>>).v4.oxide = null
    expect(parseConfigEntry(raw).profiles.v4?.oxide).toBeNull()
  })

  it.each([
    ["env", (r: Record<string, unknown>) => (r.env = "Bad Env!")],
    ["l1.chainId", (r: Record<string, unknown>) => ((r.l1 as Record<string, unknown>).chainId = "0x1")],
    ["l1.network", (r: Record<string, unknown>) => ((r.l1 as Record<string, unknown>).network = "goerli")],
    ["services url", (r: Record<string, unknown>) => ((r.services as Record<string, unknown>).fees = "not-a-url")],
    ["empty profiles", (r: Record<string, unknown>) => (r.profiles = {})],
    [
      "l2 address shape",
      (r: Record<string, unknown>) =>
        (((r.profiles as Record<string, Record<string, unknown>>).v4.l2Contracts as Record<string, Record<string, unknown>>).adminAccount.address = "0x1234"),
    ],
    [
      "oxide gitSha shape",
      (r: Record<string, unknown>) =>
        (((r.profiles as Record<string, Record<string, unknown>>).v4.oxide as Record<string, unknown>).expectedGitSha = "abc"),
    ],
  ])("rejects malformed %s", (_label, mutate) => {
    const raw = entryFixture()
    mutate(raw)
    expect(() => parseConfigEntry(raw)).toThrow(ConfigValidationError)
  })
})

describe("parseConfigDocument", () => {
  it("accepts a published document", () => {
    const doc = parseConfigDocument(documentFixture())
    expect(doc.sequence).toBe(3)
    expect(doc.schemaVersion).toBe(CONFIG_SCHEMA_VERSION)
  })

  it("rejects unknown schemaVersion", () => {
    expect(() => parseConfigDocument({ ...documentFixture(), schemaVersion: "99" })).toThrow(
      ConfigValidationError,
    )
  })

  it.each([[0], [-1], [1.5], ["3"]])("rejects sequence %s", (sequence) => {
    expect(() => parseConfigDocument({ ...documentFixture(), sequence })).toThrow(
      ConfigValidationError,
    )
  })

  it("rejects an unparseable publishedAt", () => {
    expect(() => parseConfigDocument({ ...documentFixture(), publishedAt: "yesterday" })).toThrow(
      ConfigValidationError,
    )
  })
})

describe("URL layout", () => {
  it("builds pointer and snapshot URLs under the schema-major path", () => {
    expect(pointerUrl("https://config.zk.money/", "prod")).toBe("https://config.zk.money/v1/prod.json")
    expect(snapshotUrl("https://config.zk.money", "prod", 7)).toBe(
      "https://config.zk.money/v1/prod/7.json",
    )
    expect(pointerKey("staging")).toBe("v1/staging.json")
    expect(snapshotKey("staging", 12)).toBe("v1/staging/12.json")
  })
})
