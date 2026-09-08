import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { hash, jsonBytes, readJson, pinnedFile, relativeFile, requireThat, nonempty } from "./io.mjs"
import { expandCells, expectedShots } from "./definitions.mjs"

export const AUDIT = "packages/web-wallet/scripts/ui-audit"
export const PLAN_ROOT = "packages/web-wallet/scripts/ui-capture/plans"
const TEST_SCOPE = "Supporting test reference only; execution and its mocked collaborators must be reviewed separately."

async function planFiles(root, directory = PLAN_ROOT) {
  const files = []
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`
    requireThat(!entry.isSymbolicLink(), `Plan discovery rejects symbolic links: ${relative}`)
    if (entry.isDirectory()) files.push(...await planFiles(root, relative))
    else if (entry.name.endsWith(".json")) files.push(relative)
  }
  return files.sort()
}

function testNames(source) {
  const names = new Set()
  // These are declarations for navigation, not proof that the test was executed.
  const pattern = /\b(?:it|test)(?:\.(?:only|skip|todo))?\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g
  for (const [, literal] of source.matchAll(pattern)) {
    const quoted = literal.startsWith('"') ? literal : '"' + literal.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'
    names.add(JSON.parse(quoted))
  }
  return names
}

// Pure expansion keeps profile selection testable without building or capturing the wallet.
export function expandProfile(config, definitions, requirements, profileName) {
  requireThat(config.schemaVersion === 1 && requirements.schemaVersion === 1, "Unsupported maintained catalog version")
  const profile = config.profiles[profileName]
  requireThat(profile, `Unknown audit profile: ${profileName}`)
  const plans = [], cells = [], checks = [], selected = new Map()
  const knownFlows = new Set([...definitions.values()].filter((definition) => definition.audit).map((definition) => definition.audit.id))
  const environment = (key, seen = new Set()) => {
    requireThat(!seen.has(key), `Cyclic environment group: ${key}`)
    if (config.environmentGroups[key]) return config.environmentGroups[key].flatMap((entry) => environment(entry, new Set([...seen, key])))
    requireThat(config.environments[key], `Unknown environment: ${key}`)
    return [{ id: key, ...config.environments[key] }]
  }
  for (const [file, definition] of definitions) {
    const meta = definition.audit
    if (!meta) continue
    for (const key of Object.keys(meta)) requireThat(["id", "evidenceClass", "limitations", "profiles", "checks", "checksFrom", "profileLimitations"].includes(key), `Unknown flow metadata key: ${file}/${key}`)
    requireThat(nonempty(meta.id) && meta.profiles && nonempty(meta.limitations), `Invalid flow metadata: ${file}`)
    for (const key of Object.keys(meta.profiles)) requireThat(config.profiles[key], `Unknown flow profile: ${file}/${key}`)
    const membership = meta.profiles[profileName]
    if (!membership) continue
    requireThat(Array.isArray(membership) && membership.length > 0, `Declare environments: ${file}/${profileName}`)
    requireThat(!selected.has(meta.id), `Duplicate flow in ${profileName}: ${meta.id}`)
    selected.set(meta.id, { file, definition, meta })
    plans.push({ id: meta.id, path: file, evidenceClass: meta.evidenceClass, limitations: meta.profileLimitations?.[profileName] ?? meta.limitations })
    for (const env of membership.flatMap((key) => environment(key))) {
      const { id, ...settings } = env
      cells.push({ id: `${meta.id}/${id}`, planId: meta.id, ...settings, ...(profile.record === undefined ? {} : { record: profile.record }) })
    }
    requireThat(!(meta.checks && meta.checksFrom), `Checks must have one definition: ${file}`)
    const checksOwner = meta.checksFrom ? definitions.get(relativeFile(meta.checksFrom))?.audit : meta
    requireThat(checksOwner && (!meta.checksFrom || checksOwner.id === meta.id), `Missing or mismatched checksFrom: ${file}`)
    for (const check of checksOwner.checks ?? []) checks.push({ ...check, planId: meta.id })
  }
  requireThat(plans.length > 0, `No flows selected by ${profileName}`)
  requireThat(new Set(cells.map((cell) => cell.id)).size === cells.length, `Duplicate cells in ${profileName}`)
  checks.push(...requirements.checks)
  const assertions = [], phase0Regressions = [], ids = new Set()
  for (const check of checks) {
    requireThat(nonempty(check.id) && !ids.has(check.id), `Missing or duplicate requirement: ${check.id}`)
    ids.add(check.id)
    requireThat(nonempty(check.description) && nonempty(check.limits), `Describe requirement and limits: ${check.id}`)
    const captureStates = check.planId ? [{ planId: check.planId, files: check.files }, ...Object.entries(check.also ?? {}).map(([planId, files]) => ({ planId, files }))] : []
    // A subset must not claim coverage of a requirement whose other flow is omitted.
    for (const reference of captureStates) requireThat(knownFlows.has(reference.planId), `Unknown requirement flow: ${check.id}/${reference.planId}`)
    if (captureStates.some((reference) => !selected.has(reference.planId))) continue
    for (const reference of captureStates) {
      const shots = expectedShots(selected.get(reference.planId).definition)
      requireThat(Array.isArray(reference.files) && reference.files.length > 0, `Declare checkpoint files: ${check.id}`)
      for (const file of reference.files) requireThat(shots.some((shot) => shot.file === file), `Unknown checkpoint: ${check.id}/${reference.planId}/${file}`)
    }
    const entry = { id: check.id, description: check.description, limits: check.limits, status: "planned_not_verified", captureStates,
      focusedTests: (check.tests ?? []).map((test) => ({ ...test, scope: test.scope ?? TEST_SCOPE })), externalGateIds: check.externalGateIds ?? [],
      ...(check.inheritedLimits ? { inheritedLimits: check.inheritedLimits } : {}) }
    for (const gate of entry.externalGateIds) requireThat(config.externalGates.some((candidate) => candidate.id === gate), `Unknown external gate: ${check.id}/${gate}`)
    ;(check.regression ? phase0Regressions : assertions).push(entry)
  }
  const cellIdsFor = (planIds) => cells.filter((cell) => planIds.includes(cell.planId)).map((cell) => cell.id)
  const mapped = plans.map((plan) => ({ id: `inspect-${plan.id}`, description: `Inspect every named ${plan.id} checkpoint within its declared fixture limits.`, cellIds: cellIdsFor([plan.id]) }))
  for (const check of [...assertions, ...phase0Regressions]) {
    if (check.captureStates.length) mapped.push({ id: check.id, description: check.description, cellIds: cellIdsFor(check.captureStates.map((reference) => reference.planId)) })
  }
  for (const check of profile.checks ?? []) {
    requireThat(check.planIds.every((id) => selected.has(id)), `Unknown profile-check flow: ${check.id}`)
    mapped.push({ id: check.id, description: check.description, cellIds: cellIdsFor(check.planIds) })
  }
  return {
    value: { scope: profile.scope, auditProfile: profileName, coverageDescription: profile.description, fixtureTime: config.fixtureTime,
      inputPaths: config.inputPaths, runtimeInputRoots: config.runtimeInputRoots, externalGates: config.externalGates,
      plans, cells, assertions: mapped },
    reconciliationData: { schemaVersion: 1, scope: "Generated current requirements; references do not establish execution or acceptance.",
      counts: { originalAssertions: assertions.length, phase0Regressions: phase0Regressions.length,
        withCaptureStates: assertions.filter((entry) => entry.captureStates.length).length,
        withFocusedTests: assertions.filter((entry) => entry.focusedTests.length).length },
      testFiles: [], assertions, phase0Regressions },
  }
}

export async function compileProfile(root, profileName) {
  const configPath = `${AUDIT}/profiles.json`, requirementPath = `${AUDIT}/requirements.json`
  const config = await readJson(path.join(root, configPath)), requirements = await readJson(path.join(root, requirementPath))
  const definitions = new Map()
  for (const file of await planFiles(root)) definitions.set(file, (await readJson(path.join(root, file))).value)
  const compiled = expandProfile(config.value, definitions, requirements.value, profileName)
  const data = compiled.reconciliationData
  const testPaths = new Set()
  for (const check of [...data.assertions, ...data.phase0Regressions]) for (const reference of check.focusedTests) testPaths.add(relativeFile(reference.path))
  for (const file of [...testPaths].sort()) {
    const record = await pinnedFile(root, file)
    const names = testNames(await readFile(path.join(root, file), "utf8"))
    for (const check of [...data.assertions, ...data.phase0Regressions]) for (const reference of check.focusedTests.filter((test) => test.path === file)) {
      if (reference.name !== undefined) requireThat(names.has(reference.name), `Missing named test: ${check.id}/${file}: ${reference.name}`)
    }
    data.testFiles.push(record)
  }
  compiled.value.inputPaths = [...new Set([...compiled.value.inputPaths, ...testPaths])]
  const sourcePaths = [configPath, requirementPath, ...[...definitions].filter(([, definition]) => definition.audit).map(([file]) => file)]
  const generatedFrom = await Promise.all(sourcePaths.map((file) => pinnedFile(root, file)))
  const reconciliation = { generated: true, sha256: hash(jsonBytes(data)), generatedFrom, data }
  return { value: compiled.value, path: config.path, sha256: config.sha256, reconciliation }
}

export function profileSummary(specification, definitions) {
  const cells = expandCells(specification.value)
  const shots = new Map(specification.value.plans.map((plan) => [plan.id, expectedShots(definitions.get(plan.path)).length]))
  return { profile: specification.value.auditProfile, cells: cells.length,
    screenshots: cells.reduce((count, cell) => count + shots.get(cell.planId), 0), recordings: cells.filter((cell) => cell.record).length }
}
