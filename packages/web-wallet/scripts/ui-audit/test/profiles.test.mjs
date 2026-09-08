import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { compileProfile, expandProfile, profileSummary } from "../profiles.mjs"
import { expectedShots } from "../catalog.mjs"

const root = fileURLToPath(new URL("../../../../..", import.meta.url))
const environment = { viewport: { width: 390, height: 667 }, colorScheme: "dark", safeArea: null, record: true }
function fixture() {
  const config = { schemaVersion: 1, fixtureTime: "2026-09-01T12:00:00Z", profiles: {
    smoke: { scope: "pre-final-implementation", record: false }, full: { scope: "final-integrated" },
  }, environments: { phone: environment }, environmentGroups: { phones: ["phone"] }, externalGates: [], inputPaths: ["plan.json"], runtimeInputRoots: ["dist"] }
  const definition = { scenario: "activity", finalScreenshot: false, steps: [{ action: "screenshot", file: "ready.png" }], audit: {
    id: "example", evidenceClass: "fixture-ui", limitations: "Synthetic only", profiles: { smoke: ["phones"], full: ["phones"] },
    checks: [{ id: "ready", description: "Ready control", files: ["ready.png"], limits: "Visible state only" }],
  } }
  return { config, definitions: new Map([["plan.json", definition]]), requirements: { schemaVersion: 1, checks: [] }, definition }
}
const expand = (f, profile = "full") => expandProfile(f.config, f.definitions, f.requirements, profile)

test("new checkpoints and flows generate inventories and inspection mappings without another catalog edit", () => {
  const f = fixture()
  f.definition.steps.push({ action: "screenshot", file: "success.png" })
  const another = structuredClone(f.definition)
  another.audit.id = "another"
  another.audit.checks = []
  f.definitions.set("another.json", another)
  const generated = expand(f)
  assert.deepEqual(generated.value.cells.map((cell) => cell.id), ["example/phone", "another/phone"])
  assert.deepEqual(expectedShots(f.definition).map((shot) => shot.file), ["ready.png", "success.png"])
  assert.deepEqual(profileSummary(generated, f.definitions), { profile: "full", cells: 2, screenshots: 4, recordings: 2 })
  assert.deepEqual(generated.value.assertions.find((entry) => entry.id === "inspect-another").cellIds, ["another/phone"])
})

test("smoke scope cannot imply full acceptance or inherit recording requirements", () => {
  const spec = expand(fixture(), "smoke").value
  assert.equal(spec.scope, "pre-final-implementation")
  assert.equal(spec.cells[0].record, false)
})

test("invalid selectors and metadata fail instead of silently shrinking coverage", () => {
  for (const [mutate, message] of [
    [(f) => { f.definition.audit.profiles.full = ["missing"] }, /Unknown environment/],
    [(f) => { f.definition.audit.profiles.ful = ["phone"] }, /Unknown flow profile/],
    [(f) => { f.config.environmentGroups.phones = ["phones"] }, /Cyclic/],
    [(f) => { f.definition.audit.profiles.full = ["phone", "phones"] }, /Duplicate cells/],
    [(f) => { f.definitions.set("copy.json", structuredClone(f.definition)) }, /Duplicate flow/],
    [(f) => { f.definition.audit.checks[0].files = ["missing.png"] }, /Unknown checkpoint/],
    [(f) => { f.definition.audit.checks.push(f.definition.audit.checks[0]) }, /duplicate requirement/],
    [(f) => { delete f.definition.audit.checks; f.definition.audit.checksFrom = "missing.json" }, /Missing or mismatched/],
    [(f) => { f.definition.audit.checks[0].also = { absent: ["missing.png"] } }, /Unknown requirement flow/],
    [(f) => { f.definition.audit.checks[0].externalGateIds = ["invented"] }, /Unknown external gate/],
  ]) {
    const f = fixture(); mutate(f); assert.throws(() => expand(f), message)
  }
  assert.throws(() => expand(fixture(), "typo"), /Unknown audit profile/)
})

test("alternate entry definitions share checks; subsets do not claim a cross-flow requirement", () => {
  const f = fixture()
  f.definition.audit.profiles = { full: ["phone"] }
  const alternate = structuredClone(f.definition)
  alternate.audit.profiles = { smoke: ["phone"] }
  delete alternate.audit.checks
  alternate.audit.checksFrom = "plan.json"
  f.definitions.set("alternate.json", alternate)
  assert.equal(expand(f, "smoke").reconciliationData.assertions[0].id, "ready")
  const omitted = structuredClone(f.definition)
  omitted.audit.id = "omitted"
  omitted.audit.checks = []
  f.definitions.set("omitted.json", omitted)
  f.definition.audit.checks[0].also = { omitted: ["other.png"] }
  assert.equal(expand(f, "smoke").reconciliationData.assertions.length, 0)
})

test("behavior-only and regression requirements remain separate from screenshot acceptance", () => {
  const f = fixture()
  f.requirements.checks.push({ id: "behavior", description: "Service guard", limits: "Mocked only", tests: [{ path: "test.ts" }] })
  f.definition.audit.checks[0].regression = true
  const data = expand(f).reconciliationData
  assert.equal(data.phase0Regressions[0].id, "ready")
  assert.deepEqual(data.assertions[0].captureStates, [])
  assert.equal(data.assertions[0].status, "planned_not_verified")
})

test("all maintained profiles compile current references and preserve requirement identities", async () => {
  const config = JSON.parse(await readFile(`${root}/packages/web-wallet/scripts/ui-audit/profiles.json`, "utf8"))
  for (const name of Object.keys(config.profiles)) {
    const result = await compileProfile(root, name)
    assert.ok(result.value.cells.length > 0)
    assert.equal(new Set(result.value.cells.map((cell) => cell.id)).size, result.value.cells.length)
    assert.equal(result.value.externalGates.length, 9)
    assert.ok(result.reconciliation.data.testFiles.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)))
    assert.equal(result.value.sourceApproval, undefined)
    if (name === "full") {
      for (const id of ["shell-14", "paylink-10", "paylink-11"]) assert.ok(result.reconciliation.data.assertions.some((check) => check.id === id))
      assert.ok(result.reconciliation.data.phase0Regressions.some((check) => check.id === "F13"))
    }
  }
})
