import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { expandCells, expectedShots, validateManifest } from "../catalog.mjs"
import { hash, jsonBytes } from "../io.mjs"
import { describeEpoch, linkStates, prepareEpochIndex } from "../report-epochs.mjs"

const root = fileURLToPath(new URL("../../../../..", import.meta.url))
const audit = path.join(root, "packages/web-wallet/scripts/ui-audit")
const read = async (file) => JSON.parse(await readFile(file, "utf8"))
const commit = "1".repeat(40)
const nextCommit = "2".repeat(40)

test("wave catalog keeps six affected phone environments and external source approval", async () => {
  const spec = await read(path.join(audit, "design-fidelity-v1/spec.json"))
  const cells = expandCells(spec)
  assert.equal(cells.length, 364)
  assert.equal(new Set(cells.map((cell) => cell.id)).size, 364)
  assert.equal(cells.filter((cell) => cell.record).length, 58)
  assert.equal(spec.matrices[0].planIds.length, 55)
  assert.equal(spec.matrices[0].environments.length, 6)
  assert.equal(spec.externalGates.length, 9)
  for (const key of ["sourceApproval", "sourceApprovalInput", "reconciliationPath"]) assert.equal(spec[key], undefined)
  const plans = await Promise.all(spec.plans.map(async (entry) => {
    const bytes = await readFile(path.join(root, entry.path))
    const definition = JSON.parse(bytes)
    return { ...entry, definition, sha256: hash(bytes), screenshots: expectedShots(definition) }
  }))
  assert.equal(cells.reduce((count, cell) => count + plans.find((plan) => plan.id === cell.planId).screenshots.length, 0), 1975)
  const torch = plans.find((plan) => plan.id === "scan-torch")
  assert.deepEqual(torch.definition.camera, { state: "live", torch: true })
  assert.equal(cells.filter((cell) => cell.planId === "scan-torch").length, 3)
  const qr270 = cells.find((cell) => cell.id === "share-tag-long/390x667-dark-qr270-insets")
  assert.deepEqual(qr270.safeArea, { top: 20, right: 12, bottom: 34, left: 12 })
  // Synthetic metadata checks structure only; no actual source is frozen or approved.
  const manifest = {
    ...spec, plans, cells, schemaVersion: 1, createdAt: "2026-09-01T12:00:00Z",
    source: { commit, tree: commit },
    sourceApproval: { commit, owner: "synthetic test", reference: "not approval" },
    sourceApprovalInput: { path: "/tmp/synthetic-not-an-approval.json", sha256: "a".repeat(64) },
    inputs: [{ path: "synthetic.txt", sha256: "a".repeat(64) }],
    runtimeInputs: spec.runtimeInputRoots.map((dir) => ({ path: dir + "/synthetic.js", sha256: "a".repeat(64), identitySha256: "a".repeat(64), normalization: "none" })),
  }
  assert.equal(validateManifest(manifest), manifest)
  assert.throws(() => validateManifest({ ...manifest, sourceApproval: undefined }), /explicit approval/)
  assert.throws(() => validateManifest({ ...manifest, cells: [...cells, cells[0]] }), /duplicate cell/i)
})

test("eight outcomes bind actual before/after filenames and known web references", async () => {
  const spec = await read(path.join(audit, "design-fidelity-v1/spec.json"))
  const before = await read(path.join(audit, "design-fidelity-v1/historical-18c3-states.json"))
  const config = await read(path.join(audit, "design-fidelity-v1/report.json"))
  assert.deepEqual(config.points.map((p) => p.id), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(config.retainedPoints.map((p) => p.id), Array.from({ length: 12 }, (_, i) => i + 9))
  const refs = new Set(config.references.map((r) => r.id))
  const point8 = config.points.find((point) => point.id === 8)
  assert.deepEqual(point8.before, [...point8.comparisonBefore, ...point8.historicalContextBefore])
  assert.ok(point8.comparisonBefore.every((state) => ["shell", "home-empty"].includes(state.planId)))
  assert.deepEqual(point8.comparisonBefore, point8.comparisonAfter)
  assert.ok(point8.after.every((state) => state.planId !== "paylink-claim"))
  assert.deepEqual(config.upstreamBehavior[0].before, point8.historicalContextBefore)
  assert.ok(config.upstreamBehavior[0].after.length > 0)
  assert.equal(config.implementationAttribution[0].owner, "ULT-781 foundation")
  for (const [key, catalog] of [["before", before], ["after", spec]]) {
    const files = key === "before"
      ? new Map(catalog.plans.map((plan) => [plan.id, plan.screenshots.map((shot) => shot.file)]))
      : new Map(await Promise.all(catalog.plans.map(async (plan) => [plan.id, expectedShots(await read(path.join(root, plan.path))).map((shot) => shot.file)])))
    for (const point of [...config.points, ...config.upstreamBehavior]) {
      assert.ok((point.referenceIds ?? []).every((id) => refs.has(id)))
      for (const state of point[key]) assert.ok(files.get(state.planId)?.includes(state.file), `${key}: point ${point.id}: ${state.planId}/${state.file}`)
    }
  }
})

test("historical states exclude files introduced by later claim and creator plans", async () => {
  const history = await read(path.join(audit, "design-fidelity-v1/historical-18c3-states.json"))
  assert.equal(history.captureSource, "18c3c2c934b2bbe6f22ca3639f8cada047437415")
  assert.equal(history.manifest.sha256, "a546c7d1bee08d9e32a51e1859570fe4626c87b7490fde6304032abd54ae05a7")
  const files = (id) => history.plans.find((plan) => plan.id === id).screenshots.map((shot) => shot.file)
  assert.ok(files("paylink-claim").includes("claim-background.png"))
  assert.ok(!files("paylink-claim").includes("claim-detail.png"))
  assert.ok(!files("paylinks").includes("prepared.png"))
  const spec = await read(path.join(audit, "design-fidelity-v1/spec.json"))
  for (const id of ["visitor", "visitor-retry"]) {
    const cells = expandCells(spec).filter((cell) => cell.planId === id)
    assert.equal(cells.length, 6)
    assert.deepEqual(cells.filter((cell) => cell.record).map((cell) => cell.id), [id + "/390x667-dark"])
    assert.ok(!spec.sampling.historicalReuseCandidates.includes(id))
  }
  for (const id of ["visitor-loading", "visitor-signup"]) assert.ok(spec.sampling.historicalReuseCandidates.includes(id))
})

test("current full catalog pins current declarations and preserves historical claim wording", async () => {
  const spec = await read(path.join(audit, "final-spec.json"))
  const reconciliationPath = path.join(root, spec.reconciliationPath)
  const bytes = await readFile(reconciliationPath)
  const data = JSON.parse(bytes)
  const inputs = [{ path: spec.reconciliationPath, sha256: hash(bytes) }]
  for (const entry of data.testFiles) {
    const bytes = await readFile(path.join(root, entry.path))
    assert.equal(hash(bytes), entry.sha256, entry.path)
    inputs.push({ path: entry.path, sha256: entry.sha256 })
  }
  for (const entry of [...data.assertions, ...data.phase0Regressions]) {
    for (const reference of entry.focusedTests ?? []) {
      if (!reference.declaration) continue
      const lines = (await readFile(path.join(root, reference.path), "utf8")).split(/\r?\n/)
      assert.equal(lines[reference.line - 1]?.trim(), reference.declaration, entry.id + ": " + reference.path)
    }
  }
  for (const id of ["paylink-10", "paylink-11"]) {
    const entry = data.assertions.find((entry) => entry.id === id)
    assert.match(entry.historicalRequirement.focusedTests[0].declaration, /toast/)
    assert.ok(entry.focusedTests.every((reference) => !reference.declaration.includes("toast")))
    assert.match(entry.limits, /Notifications/)
  }
  const cells = expandCells(spec)
  const plans = await Promise.all(spec.plans.map(async (entry) => {
    const bytes = await readFile(path.join(root, entry.path))
    const definition = JSON.parse(bytes)
    return { ...entry, definition, sha256: hash(bytes), screenshots: expectedShots(definition) }
  }))
  assert.equal(cells.length, 435)
  assert.equal(cells.filter((cell) => cell.record).length, 66)
  assert.equal(cells.reduce((count, cell) => count + plans.find((plan) => plan.id === cell.planId).screenshots.length, 0), 2376)
  // Synthetic approval/runtime records validate catalog structure only; no source is frozen or approved.
  const manifest = { ...spec, plans, cells, schemaVersion: 1, createdAt: "2026-09-01T12:00:00Z", source: { commit, tree: commit },
    sourceApproval: { commit, owner: "synthetic test", reference: "not approval" },
    sourceApprovalInput: { path: "/tmp/synthetic-not-an-approval.json", sha256: "a".repeat(64) }, inputs,
    reconciliation: { path: spec.reconciliationPath, sha256: hash(bytes), data },
    runtimeInputs: spec.runtimeInputRoots.map((dir) => ({ path: dir + "/synthetic.js", sha256: "a".repeat(64), identitySha256: "a".repeat(64), normalization: "none" })),
  }
  assert.equal(validateManifest(manifest), manifest)
})

async function fixture(t) {
  const dir = await mkdtemp("/tmp/ui-audit-epochs-test-")
  t.after(() => rm(dir, { recursive: true, force: true }))
  const refs = path.join(dir, "references")
  await mkdir(refs)
  await writeFile(path.join(refs, "reference.png"), "synthetic reference; not an image")
  const config = {
    schemaVersion: 1, title: "Synthetic epochs", historicalCaptureSource: commit,
    referencePolicy: "Web only", coverageNote: "Keep epochs separate", limitations: ["Synthetic input, no capture evidence"],
    references: [{ id: "web", file: "reference.png", sha256: hash("synthetic reference; not an image") }],
    points: [{ id: 1, referenceIds: ["web"], before: [{ planId: "plan", file: "screen.png" }], after: [{ planId: "plan", file: "screen.png" }] }], retainedPoints: [],
  }
  const aggregate = (source, visualStatus) => ({
    schemaVersion: 1, source: { commit: source, tree: source }, scope: "final-integrated",
    specification: { path: "/tmp/synthetic-spec", sha256: "a".repeat(64) }, manifest: { path: "/tmp/synthetic-manifest", sha256: "b".repeat(64) },
    counts: { expectedCells: 1, acceptedRuntimeCells: 1 }, localEvidenceComplete: visualStatus === "pass", finalAcceptance: false,
    errors: visualStatus === "pass" ? [] : [{ kind: "visual", message: "Uninspected" }], externalGates: [{ id: "device", status: "pending", owner: "TBD" }],
    runs: [{ cell: { id: "plan/phone", planId: "plan", viewport: { width: 390, height: 667 }, colorScheme: "dark", safeArea: null }, root: "/tmp/synthetic-run", receipt: { path: "/tmp/synthetic-run/audit-run.json", sha256: "c".repeat(64) }, report: { path: "/tmp/synthetic-run/capture/report.json", sha256: "d".repeat(64) }, runtimeStatus: "pass", geometryStatus: "pass", media: [{ path: "/tmp/synthetic-run/capture/screen.png", kind: "screenshot", bytes: 1, sha256: "e".repeat(64), visualStatus, inspection: { verdict: visualStatus } }] }],
  })
  const configFile = path.join(dir, "config.json")
  const historicalFile = path.join(dir, "history.json")
  const currentFile = path.join(dir, "current.json")
  const history = aggregate(commit, "pass")
  const current = aggregate(nextCommit, "pending")
  for (const [file, value] of [[configFile, config], [historicalFile, history], [currentFile, current]]) await writeFile(file, jsonBytes(value))
  return { dir, refs, history, current, currentFile, args: { configFile, referenceRoot: refs, historicalFile } }
}

test("preparation without a current aggregate leaves after links pending with no combined verdict", async (t) => {
  const f = await fixture(t)
  const result = await prepareEpochIndex(f.args)
  assert.equal(result.epochs.historical.source.commit, commit)
  assert.equal(result.epochs.current, null)
  assert.equal(result.points[0].after[0].matches.length, 0)
  assert.match(result.points[0].after[0].status, /pending/)
  assert.equal(result.points[0].before[0].matches[0].receipt.sha256, "c".repeat(64))
  assert.equal(Object.hasOwn(result, "localEvidenceComplete"), false)
  assert.equal(Object.hasOwn(result, "counts"), false)
})

test("epochs preserve separate source, errors, pending gates and media inspection status", async (t) => {
  const f = await fixture(t)
  f.current.manifest.data = { runtimeInputs: [{ before: ["synthetic inventory"], after: ["synthetic inventory"] }] }
  await writeFile(f.currentFile, jsonBytes(f.current))
  const result = await prepareEpochIndex({ ...f.args, currentFile: f.currentFile, currentSource: nextCommit })
  assert.deepEqual(result.epochs.current.manifest, { path: f.current.manifest.path, sha256: f.current.manifest.sha256 })
  assert.deepEqual((await read(f.currentFile)).manifest.data, f.current.manifest.data)
  assert.equal(result.epochs.historical.localEvidenceComplete, true)
  assert.equal(result.epochs.current.localEvidenceComplete, false)
  assert.deepEqual(result.epochs.current.errors, f.current.errors)
  assert.deepEqual(result.epochs.current.externalGates, f.current.externalGates)
  assert.equal(result.points[0].after[0].matches[0].visualStatus, "pending")
  assert.equal(result.epochs.current.source.commit, nextCommit)
  assert.equal(result.epochs.current.finalAcceptance, false)
  assert.match(result.points[0].status, /no point verdict/)
})

test("wrong epochs, partial current arguments, projections and changed references fail clearly", async (t) => {
  const f = await fixture(t)
  await assert.rejects(() => prepareEpochIndex({ ...f.args, currentFile: f.currentFile }), /together/)
  await assert.rejects(() => prepareEpochIndex({ ...f.args, currentFile: f.currentFile, currentSource: commit }), /own new capture source/)
  await assert.rejects(() => prepareEpochIndex({ ...f.args, currentFile: f.currentFile, currentSource: "3".repeat(40) }), /capture source differs/)
  assert.throws(() => describeEpoch("current", { value: { ...f.current, outputSerialization: {} } }, nextCommit), /original-schema/)
  await writeFile(path.join(f.refs, "reference.png"), "changed reference")
  await assert.rejects(() => prepareEpochIndex(f.args), /Reference changed/)
})

test("state links use exact report-relative paths and never borrow neighboring media", () => {
  const aggregate = { runs: [{ cell: { planId: "plan" }, report: { path: "/tmp/run/report.json" }, media: [{ path: "/tmp/run/nested/screen.png", kind: "screenshot" }] }] }
  assert.deepEqual(linkStates("current", aggregate, [{ planId: "plan", file: "screen.png" }])[0].matches, [])
  assert.deepEqual(linkStates("current", aggregate, [{ planId: "another", file: "screen.png" }])[0].matches, [])
  assert.throws(() => linkStates("current", aggregate, [{ planId: "plan", file: "../screen.png" }]), /relative file/)
})

test("upstream behavior keeps historical context separate and leaves unassigned current links empty", async (t) => {
  const f = await fixture(t)
  const config = await read(f.args.configFile)
  config.implementationAttribution = [{ owner: "Synthetic foundation", scope: "Attribution only" }]
  config.upstreamBehavior = [{ id: "behavior", before: [{ planId: "plan", file: "screen.png" }], after: [] }]
  await writeFile(f.args.configFile, jsonBytes(config))
  const result = await prepareEpochIndex({ ...f.args, currentFile: f.currentFile, currentSource: nextCommit })
  assert.deepEqual(result.implementationAttribution, config.implementationAttribution)
  assert.equal(result.upstreamBehavior[0].before[0].matches[0].receipt.sha256, "c".repeat(64))
  assert.deepEqual(result.upstreamBehavior[0].after, [])
  assert.match(result.upstreamBehavior[0].status, /no behavior or design verdict/)
  assert.equal(result.epochs.current.localEvidenceComplete, false)
  assert.equal(Object.hasOwn(result, "localEvidenceComplete"), false)
})
