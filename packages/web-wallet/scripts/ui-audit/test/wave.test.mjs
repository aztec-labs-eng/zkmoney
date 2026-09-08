import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { hash, jsonBytes } from "../io.mjs"
import { describeEpoch, linkStates, prepareEpochIndex } from "../report-epochs.mjs"

const read = async (file) => JSON.parse(await readFile(file, "utf8"))
const commit = "1".repeat(40)
const nextCommit = "2".repeat(40)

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
