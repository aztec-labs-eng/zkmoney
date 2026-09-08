import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { compareRuntime } from "../preflight.mjs"
import { writeAggregateJson } from "../aggregate-output.mjs"
import { freezeManifest, verifySource, expandCells, expectedShots, validateManifest } from "../catalog.mjs"
import { hash, jsonBytes, runtimeInputs, runtimeIdentity, externalFileRecord, writeNewJson } from "../io.mjs"

async function repoFixture(t) {
  const root = await mkdtemp("/tmp/ui-audit-source-test-")
  t.after(() => rm(root, { recursive: true, force: true }))
  const worktree = path.join(root, "worktree")
  await mkdir(worktree)
  const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Audit test", "-c", "user.email=audit-test@example.invalid", ...args], { cwd: worktree, stdio: "pipe" })
  git("init", "-q")
  const definition = { scenario: "activity", steps: [{ action: "screenshot", file: "screen.png" }], finalScreenshot: false }
  await writeFile(path.join(worktree, "plan.json"), jsonBytes(definition))
  await writeFile(path.join(worktree, "fixture.txt"), "synthetic fixture input")
  await writeFile(path.join(worktree, ".gitignore"), "dist/\n")
  await mkdir(path.join(worktree, "dist"))
  await writeFile(path.join(worktree, "dist/main.js"), "compiled synthetic test")
  git("add", ".")
  git("commit", "-qm", "Create synthetic audit test source")
  const spec = {
    scope: "pre-final-implementation", fixtureTime: "2026-09-01T12:00:00.000Z",
    plans: [{ id: "test", path: "plan.json", evidenceClass: "fixture-ui", limitations: "Synthetic test only." }],
    inputPaths: ["fixture.txt", "plan.json"], runtimeInputRoots: ["dist"],
    matrices: [{ planIds: ["test"], environments: [{ id: "phone", viewport: { width: 390, height: 667 }, colorScheme: "dark", safeArea: null, record: false }] }],
    assertions: [], externalGates: [{ id: "device", title: "Device", owner: "TBD" }],
  }
  const specFile = path.join(root, "spec.json")
  await writeFile(specFile, jsonBytes(spec))
  return { root, worktree, spec, specFile, git }
}

test("freeze pins exact committed source, fixture bytes and an explicit matrix", async (t) => {
  const f = await repoFixture(t)
  const manifest = await freezeManifest(f.specFile, f.worktree)
  assert.equal(manifest.cells[0].id, "test/phone")
  assert.equal(manifest.source.commit, f.git("rev-parse", "HEAD").toString().trim())
  assert.equal(manifest.inputs.find((input) => input.path === "fixture.txt").sha256, hash("synthetic fixture input"))
  assert.equal(manifest.plans[0].sha256, hash(await readFile(path.join(f.worktree, "plan.json"))))
  await verifySource(manifest, f.worktree)
  await writeFile(path.join(f.worktree, "fixture.txt"), "changed")
  await assert.rejects(() => verifySource(manifest, f.worktree), /clean worktree/)
  await assert.rejects(() => freezeManifest(f.specFile, f.worktree), /clean worktree/)
})

test("untracked changes and changed commits cannot reuse a frozen catalog", async (t) => {
  const f = await repoFixture(t)
  const manifest = await freezeManifest(f.specFile, f.worktree)
  await writeFile(path.join(f.worktree, "extra.txt"), "new input")
  await assert.rejects(() => verifySource(manifest, f.worktree), /clean worktree/)
  f.git("add", ".")
  f.git("commit", "-qm", "Change synthetic source")
  await assert.rejects(() => verifySource(manifest, f.worktree), /frozen source/)
})

test("runtime records hash private generated files and reject symlinks", async (t) => {
  const f = await repoFixture(t)
  await mkdir(path.join(f.worktree, "dist"), { recursive: true })
  await writeFile(path.join(f.worktree, "dist/main.js"), "compiled synthetic test")
  const records = await runtimeInputs(f.worktree, ["dist"])
  assert.equal(records[0].sha256, hash("compiled synthetic test"))
  await symlink(path.join(f.worktree, "fixture.txt"), path.join(f.worktree, "dist/link"))
  await assert.rejects(() => runtimeInputs(f.worktree, ["dist"]), /private copy/)
})

test("output cannot overwrite an artifact or write inside the checkout", async (t) => {
  const f = await repoFixture(t)
  const out = path.join(f.root, "out.json")
  await writeNewJson(out, { value: 1 })
  await assert.rejects(() => writeNewJson(out, { value: 2 }), /EEXIST/)
  await assert.rejects(() => writeNewJson(path.join(f.worktree, "out.json"), {}), /outside a repository/)
  await assert.rejects(() => writeNewJson(path.join(f.worktree, ".git/out.json"), {}), /outside a repository/)
  await assert.rejects(() => externalFileRecord("relative.json"), /absolute path/)
  await assert.rejects(() => externalFileRecord(path.join(f.worktree, "fixture.txt")), /outside a repository/)
})

test("compact aggregate output preserves JSON data, hash formatting and output guards", async (t) => {
  const f = await repoFixture(t)
  const value = { localEvidenceComplete: false, errors: [{ kind: "visual", message: "Uninspected" }], runs: [{ receipt: { runtimeInputs: { before: ["input"], after: ["input"] } } }] }
  const pretty = path.join(f.root, "pretty.json")
  const compact = path.join(f.root, "compact.json")
  const frozenBytes = `${JSON.stringify(value, null, 2)}\n`
  await writeNewJson(pretty, value)
  await writeAggregateJson(compact, value)
  assert.equal(await readFile(pretty, "utf8"), frozenBytes)
  assert.equal(jsonBytes(value), frozenBytes)
  assert.equal(await readFile(compact, "utf8"), `${JSON.stringify(value)}\n`)
  assert.deepEqual(JSON.parse(await readFile(compact, "utf8")), value)
  assert.ok((await readFile(compact)).length < (await readFile(pretty)).length)
  await assert.rejects(() => writeAggregateJson(compact, value), /EEXIST/)
  for (const out of [path.join(f.worktree, "out.json"), path.join(f.worktree, ".git/out.json")]) {
    await assert.rejects(() => writeAggregateJson(out, value), /outside a repository/)
  }
})

test("plans cannot overwrite states or put media above their output root", () => {
  assert.throws(() => expectedShots({ steps: [{ action: "screenshot", file: "final.png" }] }), /Duplicate screenshot/)
  assert.throws(() => expectedShots({ steps: [{ action: "screenshot", file: "../outside.png" }] }), /relative file/)
  const cells = expandCells({ matrices: [{ planIds: ["a", "b"], environments: [{ id: "short-dark", record: true }, { id: "short-light", record: false }] }] })
  assert.deepEqual(cells.map((cell) => cell.record), [true, false, true, false])
})


test("portable Noir identities omit only diagnostic paths and retain code/source changes", () => {
  const artifact = { noir_version: "test", bytecode: "compiled-code", file_map: { 1: { source: "fn main() {}", path: "/tmp/first/src/main.nr" } } }
  const before = runtimeIdentity(Buffer.from(JSON.stringify(artifact)), "artifact.json")
  artifact.file_map[1].path = "/tmp/second/src/main.nr"
  const relocated = runtimeIdentity(Buffer.from(JSON.stringify(artifact)), "artifact.json")
  assert.deepEqual(before, relocated)
  artifact.bytecode = "different-code"
  assert.notEqual(before.identitySha256, runtimeIdentity(Buffer.from(JSON.stringify(artifact)), "artifact.json").identitySha256)
  artifact.bytecode = "compiled-code"
  artifact.file_map[1].source = "fn changed() {}"
  assert.notEqual(before.identitySha256, runtimeIdentity(Buffer.from(JSON.stringify(artifact)), "artifact.json").identitySha256)
})


test("preflight accepts matching built inputs and rejects stale compiled code", async (t) => {
  const f = await repoFixture(t)
  const other = path.join(f.root, "other")
  execFileSync("git", ["clone", "-q", f.worktree, other])
  await mkdir(path.join(other, "dist"))
  await writeFile(path.join(other, "dist/main.js"), "compiled synthetic test")
  const args = { specFile: f.specFile, worktree: f.worktree, compareWorktree: other }
  const matching = await compareRuntime(args)
  assert.equal(matching.ok, true)
  assert.equal(matching.snapshots[0].runtimeIdentitySha256, matching.snapshots[1].runtimeIdentitySha256)
  await writeFile(path.join(other, "dist/main.js"), "stale compiled code")
  const different = await compareRuntime(args)
  assert.equal(different.ok, false)
  assert.equal(different.sameSource, true)
  assert.equal(different.differences[0].path, "dist/main.js")
})


test("runtime backups retain raw hashes while comparing diagnostic paths portably", async (t) => {
  const f = await repoFixture(t)
  const artifact = { noir_version: "test", bytecode: "code", file_map: { 1: { source: "fn main() {}", path: "/tmp/owner/main.nr" } } }
  await writeFile(path.join(f.worktree, "dist/artifact.json"), JSON.stringify(artifact))
  await writeFile(path.join(f.worktree, "dist/artifact.json.bak"), JSON.stringify(artifact))
  const before = await runtimeInputs(f.worktree, ["dist"])
  artifact.file_map[1].path = "/tmp/manager/main.nr"
  await writeFile(path.join(f.worktree, "dist/artifact.json.bak"), JSON.stringify(artifact))
  const after = await runtimeInputs(f.worktree, ["dist"])
  const backup = (records) => records.find((record) => record.path.endsWith(".bak"))
  assert.notEqual(backup(before).sha256, backup(after).sha256)
  assert.equal(backup(before).identitySha256, backup(after).identitySha256)
  assert.equal(backup(after).normalization, "noir-file-map-paths-v1")
  artifact.bytecode = "changed code"
  await writeFile(path.join(f.worktree, "dist/artifact.json.bak"), JSON.stringify(artifact))
  assert.notEqual(backup(after).identitySha256, backup(await runtimeInputs(f.worktree, ["dist"])).identitySha256)
})

test("preflight rejects invalid runtime roots before walking and identifies invalid JSON", async (t) => {
  const f = await repoFixture(t)
  const other = path.join(f.root, "other")
  execFileSync("git", ["clone", "-q", f.worktree, other])
  for (const roots of [undefined, [], "dist", ["../dist"], ["/tmp/dist"]]) {
    await writeFile(f.specFile, jsonBytes({ ...f.spec, runtimeInputRoots: roots }))
    await assert.rejects(() => compareRuntime({ specFile: f.specFile, worktree: f.worktree, compareWorktree: other }), /runtime input roots|relative file path/)
  }
  await writeFile(path.join(f.worktree, "dist/broken.json"), "not JSON")
  await assert.rejects(() => runtimeInputs(f.worktree, ["dist"]), /Invalid runtime JSON dist\/broken.json:/)
})


test("final freeze binds an external approval to the actual clean source", async (t) => {
  const f = await repoFixture(t)
  await writeFile(f.specFile, jsonBytes({ ...f.spec, scope: "final-integrated" }))
  await assert.rejects(() => freezeManifest(f.specFile, f.worktree), /explicit approval/)
  const approvalFile = path.join(f.root, "approval.json")
  const approval = { commit: "a".repeat(40), owner: "fixture manager", reference: "synthetic release record" }
  await writeFile(approvalFile, jsonBytes(approval))
  await assert.rejects(() => freezeManifest(f.specFile, f.worktree, approvalFile), /explicit approval/)
  approval.commit = f.git("rev-parse", "HEAD").toString().trim()
  await writeFile(approvalFile, jsonBytes(approval))
  const manifest = await freezeManifest(f.specFile, f.worktree, approvalFile)
  assert.deepEqual(manifest.sourceApproval, approval)
  assert.equal(manifest.sourceApprovalInput.sha256, hash(await readFile(approvalFile)))
  await assert.rejects(() => freezeManifest(f.specFile, f.worktree, path.join(f.worktree, "plan.json")), /outside a repository/)
})


test("source approval cannot be embedded in a specification or lose its input identity", async (t) => {
  const f = await repoFixture(t)
  const approval = { commit: f.git("rev-parse", "HEAD").toString().trim(), owner: "fixture manager", reference: "synthetic test only" }
  const approvalFile = path.join(f.root, "approval.json")
  await writeFile(approvalFile, jsonBytes(approval))
  for (const embedded of [{ sourceApproval: approval }, { sourceApprovalInput: { path: approvalFile, sha256: hash(jsonBytes(approval)) } }]) {
    await writeFile(f.specFile, jsonBytes({ ...f.spec, scope: "final-integrated", ...embedded }))
    await assert.rejects(() => freezeManifest(f.specFile, f.worktree), /never inside the specification/)
    await assert.rejects(() => freezeManifest(f.specFile, f.worktree, approvalFile), /never inside the specification/)
  }
  await writeFile(f.specFile, jsonBytes({ ...f.spec, scope: "final-integrated" }))
  const manifest = await freezeManifest(f.specFile, f.worktree, approvalFile)
  for (const input of [undefined, {}, { path: "relative.json", sha256: hash("x") }, { path: "/var/approval.json", sha256: hash("x") }, { path: "/tmp/../var/approval.json", sha256: hash("x") }, { path: approvalFile, sha256: "wrong" }]) {
    assert.throws(() => validateManifest({ ...manifest, sourceApprovalInput: input }), /external approval input/)
  }
})


test("reconciliation binds original assertions to real states and pinned focused tests", async (t) => {
  const f = await repoFixture(t)
  const data = {
    schemaVersion: 1, counts: { originalAssertions: 1, phase0Regressions: 0, withCaptureStates: 1, withFocusedTests: 1 },
    testFiles: [{ path: "fixture.txt", sha256: hash("synthetic fixture input") }],
    assertions: [{ id: "original-1", description: "Synthetic original assertion", limits: "No actual wallet evidence", status: "planned_not_verified", captureStates: [{ planId: "test", files: ["screen.png"] }], focusedTests: [{ path: "fixture.txt" }], externalGateIds: ["device"] }],
    phase0Regressions: [],
  }
  await writeFile(path.join(f.worktree, "assertions.json"), jsonBytes(data))
  f.git("add", "assertions.json")
  f.git("commit", "-qm", "Add synthetic reconciliation")
  await writeFile(f.specFile, jsonBytes({ ...f.spec, reconciliationPath: "assertions.json", inputPaths: [...f.spec.inputPaths, "assertions.json"], assertions: [{ id: "original-1", description: "Synthetic assertion", cellIds: ["test/phone"] }] }))
  const manifest = await freezeManifest(f.specFile, f.worktree)
  assert.deepEqual(manifest.reconciliation.data, data)
  for (const mutate of [
    (m) => { m.reconciliation.data.assertions[0].captureStates[0].files = ["absent.png"] },
    (m) => { m.reconciliation.data.testFiles[0].sha256 = hash("changed test") },
    (m) => { m.reconciliation.data.assertions[0].status = "pass" },
    (m) => { m.reconciliation.data.assertions.push(m.reconciliation.data.assertions[0]); m.reconciliation.data.counts.originalAssertions++ },
    (m) => { m.assertions = [] },
    (m) => { m.reconciliation.data.counts.withFocusedTests = 2 },
    (m) => { m.reconciliation.data.counts.withCaptureStates = 0 },
  ]) {
    const changed = structuredClone(manifest)
    mutate(changed)
    assert.throws(() => validateManifest(changed), /capture state|Focused test|declare acceptance|Duplicate reconciliation|assertion cells|coverage counts/)
  }
})

// This exercises the real freeze/verify path, including metadata provenance and current hashes.
test("profile freeze generates current test hashes without line pins and rejects tampered derived inputs", async (t) => {
  const f = await repoFixture(t)
  const { AUDIT, PLAN_ROOT, compileProfile } = await import("../profiles.mjs")
  await mkdir(path.join(f.worktree, AUDIT), { recursive: true })
  await mkdir(path.join(f.worktree, PLAN_ROOT), { recursive: true })
  const relativePlan = `${PLAN_ROOT}/test.json`
  await writeFile(path.join(f.worktree, relativePlan), jsonBytes({ scenario: "activity", steps: [{ action: "screenshot", file: "screen.png" }], finalScreenshot: false,
    audit: { id: "test", evidenceClass: "fixture-ui", limitations: "Synthetic only", profiles: { smoke: ["phone"], full: ["phone"] },
      checks: [{ id: "ready", description: "Synthetic ready state", files: ["screen.png"], tests: [{ path: "fixture.txt", name: "is ready" }], limits: "No actual wallet evidence" }] } }))
  await writeFile(path.join(f.worktree, "fixture.txt"), 'it("is ready", () => {})\n')
  await writeFile(path.join(f.worktree, AUDIT, "requirements.json"), jsonBytes({ schemaVersion: 1, checks: [] }))
  await writeFile(path.join(f.worktree, AUDIT, "profiles.json"), jsonBytes({ schemaVersion: 1, fixtureTime: f.spec.fixtureTime,
    profiles: { smoke: { scope: "pre-final-implementation", record: false }, full: { scope: "final-integrated" } },
    inputPaths: [AUDIT, PLAN_ROOT, "fixture.txt"], runtimeInputRoots: ["dist"], externalGates: f.spec.externalGates, environmentGroups: {},
    environments: { phone: { viewport: { width: 390, height: 667 }, colorScheme: "dark", safeArea: null, record: true } } }))
  f.git("add", "."); f.git("commit", "-qm", "Add generated profile fixture")
  const manifest = await freezeManifest(undefined, f.worktree, undefined, { profile: "smoke" })
  await verifySource(manifest, f.worktree)
  assert.equal(manifest.reconciliation.generated, true)
  assert.equal(manifest.reconciliation.data.testFiles[0].sha256, hash('it("is ready", () => {})\n'))
  assert.equal(manifest.cells[0].record, false)
  for (const mutate of [
    (m) => { m.reconciliation.data.assertions[0].description = "changed" },
    (m) => { m.reconciliation.generatedFrom[0].sha256 = "0".repeat(64) },
    (m) => { m.reconciliation.generatedFrom = [] },
  ]) {
    const changed = structuredClone(manifest); mutate(changed)
    assert.throws(() => validateManifest(changed), /reconciliation/)
  }
  await assert.rejects(() => freezeManifest(undefined, f.worktree, undefined, { profile: "full" }), /explicit approval/)
  await assert.rejects(() => freezeManifest(f.specFile, f.worktree, undefined, { profile: "smoke" }), /exactly one/)
  // Moving and editing the test updates its generated hash with no flow/config edit.
  await writeFile(path.join(f.worktree, "fixture.txt"), '\n\n// changed implementation\nit("is ready", () => { assert.ok(true) })\n')
  f.git("add", "."); f.git("commit", "-qm", "Change only supporting test")
  const updated = await freezeManifest(undefined, f.worktree, undefined, { profile: "smoke" })
  assert.notEqual(updated.reconciliation.data.testFiles[0].sha256, manifest.reconciliation.data.testFiles[0].sha256)
  assert.equal(updated.reconciliation.data.assertions[0].focusedTests[0].name, "is ready")
  await assert.rejects(() => verifySource(manifest, f.worktree), /frozen source/)
  await writeFile(path.join(f.worktree, "fixture.txt"), 'it("renamed", () => {})\n')
  await assert.rejects(() => compileProfile(f.worktree, "smoke"), /Missing named test/)
  await rm(path.join(f.worktree, "fixture.txt"))
  await assert.rejects(() => compileProfile(f.worktree, "smoke"), /ENOENT/)
})
