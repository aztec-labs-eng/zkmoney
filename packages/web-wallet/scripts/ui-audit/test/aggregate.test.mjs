import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { aggregate } from "../aggregate.mjs"
import { ERROR_ARRAYS, expectedShots, validateManifest } from "../catalog.mjs"
import { fileRecord, hash, jsonBytes } from "../io.mjs"

const commit = "a".repeat(40)
const tree = "b".repeat(40)
const digest = "c".repeat(64)
const save = (file, data) => writeFile(file, jsonBytes(data))

async function fixture(t, count = 1) {
  const root = await mkdtemp(path.join(tmpdir(), "ui-audit-unit-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const definition = { scenario: "activity", steps: [{ action: "screenshot", file: "home.png", state: "Synthetic test state" }], finalScreenshot: false }
  const manifest = {
    schemaVersion: 1, scope: "pre-final-implementation", source: { commit, tree }, createdAt: "2026-09-01T10:00:00.000Z", fixtureTime: "2026-09-01T12:00:00.000Z",
    plans: [{ id: "home", path: "packages/web-wallet/scripts/ui-capture/plans/home.json", sha256: digest, definition, screenshots: expectedShots(definition), evidenceClass: "fixture-ui", limitations: "Synthetic unit-test records; not wallet evidence." }],
    inputs: [{ path: "fixture.ts", sha256: digest }], runtimeInputRoots: ["dist"], runtimeInputs: [{ path: "dist/main.js", sha256: digest, identitySha256: digest, normalization: "none", bytes: 10 }],
    cells: Array.from({ length: count }, (_, i) => ({ id: `home-${i}`, planId: "home", viewport: { width: 390 + i, height: 667 }, colorScheme: "dark", safeArea: null, record: false })),
    assertions: [], externalGates: [{ id: "device", title: "Physical device", owner: "TBD" }], historicalEvidence: [{ title: "Old owner capture; context only", source: "d".repeat(40) }],
  }
  const manifestFile = path.join(root, "manifest.json")
  await save(manifestFile, manifest)
  const manifestHash = hash(await readFile(manifestFile))
  const runRoots = []
  for (const [i, cell] of manifest.cells.entries()) {
    const runRoot = path.join(root, `explicit-root-${i}`)
    await mkdir(runRoot)
    runRoots.push(runRoot)
    const mediaPath = path.join(runRoot, "home.png")
    await writeFile(mediaPath, "synthetic test bytes; not an image or capture")
    const report = {
      ok: true, evidence: "demo rendering and navigation", commit, cssHash: digest, browser: "synthetic-unit-test", plan: `/independent/worktree-${i}/${manifest.plans[0].path}`, scenario: "activity", fixtureTime: manifest.fixtureTime,
      viewport: cell.viewport, colorScheme: cell.colorScheme, safeArea: null, videos: [],
      steps: [{ index: 0, ...definition.steps[0], ok: true }],
      screenshots: [{ file: mediaPath, state: "Synthetic test state", fullPage: false, viewport: cell.viewport, geometry: { scrollWidth: cell.viewport.width, viewportWidth: cell.viewport.width, sheets: [] }, url: "http://127.0.0.1:5786/", at: 1 }],
      ...Object.fromEntries(ERROR_ARRAYS.map((key) => [key, []])),
    }
    const reportFile = path.join(runRoot, "report.json")
    await save(reportFile, report)
    const source = { commit, tree, branch: `independent-branch-${i}` }
    const runtimeInputs = manifest.runtimeInputs
    const receipt = { schemaVersion: 1, cellId: cell.id, manifestSha256: manifestHash, scope: manifest.scope, plan: { path: manifest.plans[0].path, sha256: manifest.plans[0].sha256 }, sourceInputs: manifest.inputs, exitCode: 0, startedAt: "2026-09-01T10:01:00.000Z", finishedAt: "2026-09-01T10:02:00.000Z", worktree: { path: `/independent/worktree-${i}`, sourceBefore: source, sourceAfter: source }, runtimeInputs: { before: runtimeInputs, after: runtimeInputs }, report: await fileRecord(reportFile), media: [await fileRecord(mediaPath)] }
    await save(path.join(runRoot, "audit-run.json"), receipt)
  }
  const options = { manifestFile, runRoots }
  async function inspect() {
    const result = await aggregate(options)
    const inspection = result.inspectionTemplate
    for (const row of inspection.media) Object.assign(row, { verdict: "pass", reviewer: "unit-test fixture", inspectedAt: "2026-09-01T10:03:00.000Z", notes: "Synthetic test acknowledgment only." })
    options.inspectionsFile = path.join(root, "inspections.json")
    await save(options.inspectionsFile, inspection)
    return inspection
  }
  async function editReport(edit, index = 0, repin = true) {
    const receiptFile = path.join(runRoots[index], "audit-run.json")
    const receipt = JSON.parse(await readFile(receiptFile))
    const report = JSON.parse(await readFile(receipt.report.path))
    edit(report)
    await save(receipt.report.path, report)
    if (repin) { receipt.report = await fileRecord(receipt.report.path); await save(receiptFile, receipt) }
  }
  return { root, manifest, options, inspect, editReport }
}

test("two explicit roots preserve independent worktree identities and require inspection", async (t) => {
  const f = await fixture(t, 2)
  const pending = await aggregate(f.options)
  assert.equal(pending.localEvidenceComplete, false)
  assert.equal(pending.errors.filter((error) => error.kind === "visual").length, 2)
  await f.inspect()
  const result = await aggregate(f.options)
  assert.equal(result.localEvidenceComplete, true)
  assert.equal(result.finalAcceptance, false)
  assert.deepEqual(result.runs.map((run) => run.receipt.worktree.path), ["/independent/worktree-0", "/independent/worktree-1"])
  assert.equal(result.historicalEvidence.length, 1)
  assert.equal(result.counts.expectedCells, 2)
  assert.equal(result.externalGates[0].status, "pending")
})

test("missing and duplicate cells cannot be hidden by counts", async (t) => {
  const f = await fixture(t, 2)
  await f.inspect()
  const result = await aggregate({ ...f.options, runRoots: [f.options.runRoots[0], f.options.runRoots[0]] })
  assert.equal(result.localEvidenceComplete, false)
  assert(result.errors.some((error) => error.message.includes("Duplicate cell")))
  assert(result.errors.some((error) => error.message === "Missing required cell"))
})

for (const [name, edit, message] of [
  ["failed report", (r) => { r.ok = false }, "Runtime report failed"],
  ["source mismatch", (r) => { r.commit = "f".repeat(40) }, "Report source"],
  ["failed step", (r) => { r.steps[0].ok = false }, "Plan step failed"],
  ["missing step", (r) => { r.steps = [] }, "Missing or extra plan steps"],
  ["changed step", (r) => { r.steps[0].file = "other.png" }, "Report step differs"],
  ["missing state", (r) => { r.screenshots = [] }, "Missing or extra screenshot"],
  ["wrong preference", (r) => { r.colorScheme = "light" }, "Report environment"],
  ["wrong inset", (r) => { r.safeArea = { top: 1, right: 0, bottom: 0, left: 0 } }, "Report environment"],
  ["overflow despite ok", (r) => { r.screenshots[0].geometry.scrollWidth = 999 }, "horizontal overflow"],
  ["missing geometry", (r) => { delete r.screenshots[0].geometry }, "Missing geometry"],
  ["missing sheet geometry", (r) => { delete r.screenshots[0].geometry.sheets }, "Missing sheet geometry"],
  ["offscreen sheet", (r) => { r.screenshots[0].geometry.sheets = [{ top: -30, bottom: 700, height: 730, clientHeight: 730, scrollHeight: 800 }] }, "Sheet outside viewport"],
  ["wrong viewport", (r) => { r.screenshots[0].viewport = { width: 400, height: 667 } }, "Screenshot viewport"],
  ["unexpected recording", (r) => { r.videos = [{}] }, "Recording coverage"],
]) {
  test(`rejects ${name}`, async (t) => {
    const f = await fixture(t)
    await f.editReport(edit)
    const result = await aggregate(f.options)
    assert.equal(result.localEvidenceComplete, false)
    assert(result.errors.some((error) => error.message.includes(message)), JSON.stringify(result.errors))
  })
}

for (const key of ERROR_ARRAYS) {
  test(`rejects failed or missing ${key}`, async (t) => {
    const f = await fixture(t)
    await f.editReport((report) => { report[key] = ["unexpected activity"] })
    assert((await aggregate(f.options)).errors.some((error) => error.message.includes(key)))
    await f.editReport((report) => { delete report[key] })
    assert((await aggregate(f.options)).errors.some((error) => error.message.includes(key)))
  })
}

test("changed report and media hashes fail independently of report.ok", async (t) => {
  const f = await fixture(t)
  await f.editReport((report) => { report.browser = "changed" }, 0, false)
  assert((await aggregate(f.options)).errors.some((error) => error.message.includes("Report hash changed")))
  await f.editReport(() => {})
  await writeFile(path.join(f.options.runRoots[0], "home.png"), "changed media")
  assert((await aggregate(f.options)).errors.some((error) => error.message.includes("Media hash/size changed")))
})

test("stale, failed, duplicate and anonymous inspection records cannot pass", async (t) => {
  const f = await fixture(t)
  const baseline = await f.inspect()
  for (const patch of [{ mediaSha256: "f".repeat(64) }, { receiptSha256: "f".repeat(64) }, { verdict: "fail" }, { reviewer: "" }, { notes: "" }, { inspectedAt: "invalid" }, { inspectedAt: "2026-08-01T00:00:00Z" }]) {
    const changed = structuredClone(baseline)
    Object.assign(changed.media[0], patch)
    await save(f.options.inspectionsFile, changed)
    assert.equal((await aggregate(f.options)).localEvidenceComplete, false)
  }
  baseline.media.push(baseline.media[0])
  await save(f.options.inspectionsFile, baseline)
  assert((await aggregate(f.options)).errors.some((error) => error.message.includes("Duplicate inspection")))
})

test("receipt must bind both source snapshots, runtime inputs and fresh capture time", async (t) => {
  const f = await fixture(t)
  const receiptFile = path.join(f.options.runRoots[0], "audit-run.json")
  const baseline = JSON.parse(await readFile(receiptFile))
  for (const edit of [
    (r) => { r.worktree.sourceAfter.commit = "f".repeat(40) },
    (r) => { r.runtimeInputs.after = [] },
    (r) => { r.runtimeInputs.before[0].sha256 = "f".repeat(64); r.runtimeInputs.before[0].identitySha256 = "f".repeat(64); r.runtimeInputs.after = structuredClone(r.runtimeInputs.before) },
    (r) => { r.startedAt = "2025-01-01T00:00:00Z" },
    (r) => { r.manifestSha256 = "f".repeat(64) },
    (r) => { r.exitCode = 1 },
    (r) => { r.plan.sha256 = "f".repeat(64) },
    (r) => { r.sourceInputs = [] },
  ]) {
    const changed = structuredClone(baseline)
    edit(changed)
    await save(receiptFile, changed)
    assert.equal((await aggregate(f.options)).localEvidenceComplete, false)
  }
})

test("manifest rejects empty, duplicate and unknown required cells", async (t) => {
  const f = await fixture(t)
  assert.throws(() => validateManifest({ ...f.manifest, cells: [] }), /no required cells/)
  assert.throws(() => validateManifest({ ...f.manifest, cells: [f.manifest.cells[0], { ...f.manifest.cells[0], id: "recording-only-duplicate", record: true }] }), /Duplicate plan\/environment cell/)
  assert.throws(() => validateManifest({ ...f.manifest, cells: [f.manifest.cells[0], f.manifest.cells[0]] }), /duplicate cell ID/)
  assert.throws(() => validateManifest({ ...f.manifest, cells: [{ ...f.manifest.cells[0], planId: "missing" }] }), /Unknown cell plan/)
  assert.throws(() => validateManifest({ ...f.manifest, scope: "final-integrated" }), /explicit approval/)
})

test("a required recording cannot be replaced by screenshots", async (t) => {
  const f = await fixture(t)
  f.manifest.cells[0].record = true
  await save(f.options.manifestFile, f.manifest)
  const receiptFile = path.join(f.options.runRoots[0], "audit-run.json")
  const receipt = JSON.parse(await readFile(receiptFile))
  receipt.manifestSha256 = hash(await readFile(f.options.manifestFile))
  await save(receiptFile, receipt)
  const result = await aggregate(f.options)
  assert.equal(result.localEvidenceComplete, false)
  assert(result.errors.some((error) => error.message.includes("Recording coverage")))
})

test("final acceptance requires exact-source external evidence as well as local inspection", async (t) => {
  const f = await fixture(t)
  f.manifest.scope = "final-integrated"
  f.manifest.sourceApproval = { commit, owner: "synthetic manager", reference: "Synthetic unit-test approval only" }
  f.manifest.sourceApprovalInput = { path: "/tmp/synthetic-approval.json", sha256: hash("synthetic approval") }
  await save(f.options.manifestFile, f.manifest)
  const receiptFile = path.join(f.options.runRoots[0], "audit-run.json")
  const receipt = JSON.parse(await readFile(receiptFile))
  receipt.scope = f.manifest.scope
  receipt.manifestSha256 = hash(await readFile(f.options.manifestFile))
  await save(receiptFile, receipt)
  const inspection = await f.inspect()
  assert.equal((await aggregate(f.options)).finalAcceptance, false)
  const evidence = path.join(f.root, "synthetic-external.txt")
  await writeFile(evidence, "Synthetic external evidence for the unit test, not a device check.")
  inspection.externalGates[0] = { id: "device", sourceCommit: commit, owner: "synthetic device reviewer", verdict: "pass", checkedAt: "2026-09-01T10:04:00.000Z", notes: "Synthetic acceptance unit test", evidence: [await fileRecord(evidence)] }
  await save(f.options.inspectionsFile, inspection)
  assert.equal((await aggregate(f.options)).finalAcceptance, true)
  inspection.externalGates[0].sourceCommit = "f".repeat(40)
  await save(f.options.inspectionsFile, inspection)
  assert.equal((await aggregate(f.options)).finalAcceptance, false)
  inspection.externalGates[0].sourceCommit = commit
  await save(f.options.inspectionsFile, inspection)
  await writeFile(evidence, "changed")
  assert.equal((await aggregate(f.options)).finalAcceptance, false)
})
