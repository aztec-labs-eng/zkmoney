import { validateReconciliation } from "./reconciliation.mjs"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { gitSource, isCommit, isHash, nonempty, pinnedFile, readJson, relativeFile, requireThat, runtimeInputs, trackedInputs, externalFileRecord } from "./io.mjs"

export const same = isDeepStrictEqual
export const WALLET = "packages/web-wallet"
export const ERROR_ARRAYS = ["externalRequests", "proxyRequests", "blockedWebSockets", "blockedRedirects", "requestErrors", "pageErrors", "consoleErrors", "serviceInitiators", "verificationErrors"]

function unique(entries, label) {
  requireThat(Array.isArray(entries), `${label} must be an array`)
  const ids = new Set()
  for (const entry of entries) {
    requireThat(nonempty(entry.id) && !ids.has(entry.id), `Missing or duplicate ${label} ID: ${entry.id}`)
    ids.add(entry.id)
  }
  return ids
}

export function validateEnvironment(cell) {
  requireThat(Number.isInteger(cell.viewport?.width) && cell.viewport.width > 0 && Number.isInteger(cell.viewport?.height) && cell.viewport.height > 0, `Invalid viewport: ${cell.id}`)
  requireThat(["dark", "light"].includes(cell.colorScheme), `Invalid browser preference: ${cell.id}`)
  requireThat(typeof cell.record === "boolean", `Declare recording requirement: ${cell.id}`)
  if (cell.safeArea !== null) {
    requireThat(cell.safeArea && same(Object.keys(cell.safeArea).sort(), ["bottom", "left", "right", "top"]), `Declare all four insets or null: ${cell.id}`)
    requireThat(Object.values(cell.safeArea).every((v) => Number.isFinite(v) && v >= 0 && v <= 200), `Invalid insets: ${cell.id}`)
  }
}

export function expectedShots(plan) {
  const shots = (plan.steps ?? []).filter((step) => step.action === "screenshot").map((step) => ({ file: step.file, state: step.state ?? step.file, fullPage: step.fullPage ?? plan.fullPage ?? false }))
  if (plan.finalScreenshot !== false) {
    const bootstrap = plan.bootstrap ?? (plan.scenario === "onboarding" ? "/claim?demo=onboarding&mock=create&handle=demo" : `/?demo=${plan.scenario ?? "activity"}`)
    shots.push({ file: "final.png", state: plan.state ?? plan.path ?? bootstrap, fullPage: plan.fullPage ?? false })
  }
  const names = new Set()
  for (const shot of shots) {
    relativeFile(shot.file)
    requireThat(!names.has(shot.file), `Duplicate screenshot filename: ${shot.file}`)
    requireThat(nonempty(shot.state) && typeof shot.fullPage === "boolean", `Invalid screenshot: ${shot.file}`)
    names.add(shot.file)
  }
  requireThat(shots.length > 0, "A capture plan must name at least one screenshot")
  return shots
}

export function expandCells(spec) {
  const cells = [...(spec.cells ?? [])]
  for (const matrix of spec.matrices ?? []) {
    requireThat(Array.isArray(matrix.planIds) && Array.isArray(matrix.environments), "Matrix requires plan IDs and environments")
    for (const planId of matrix.planIds) {
      for (const environment of matrix.environments) {
        requireThat(nonempty(environment.id), "Matrix environment requires an ID")
        const { id, ...settings } = environment
        cells.push({ id: `${planId}/${id}`, planId, ...settings })
      }
    }
  }
  return cells
}

export function validateManifest(manifest) {
  requireThat(manifest.schemaVersion === 1, "Unsupported audit manifest version")
  requireThat(["pre-final-implementation", "final-integrated"].includes(manifest.scope), "Declare the audit scope")
  requireThat(isCommit(manifest.source?.commit) && isCommit(manifest.source?.tree), "Manifest requires exact source commit and tree")
  requireThat(nonempty(manifest.createdAt) && Number.isFinite(Date.parse(manifest.createdAt)), "Manifest requires creation time")
  requireThat(nonempty(manifest.fixtureTime) && Number.isFinite(Date.parse(manifest.fixtureTime)), "Manifest requires fixture time")
  if (manifest.scope === "final-integrated") {
    const approval = manifest.sourceApproval
    const approvalInput = manifest.sourceApprovalInput
    requireThat(approval?.commit === manifest.source.commit && nonempty(approval.owner) && nonempty(approval.reference), "Final manifest requires explicit approval of this source")
    requireThat(nonempty(approvalInput?.path) && path.isAbsolute(approvalInput.path) && path.normalize(approvalInput.path).startsWith("/tmp/") && isHash(approvalInput.sha256), "Final manifest requires the external approval input path and hash")
  }
  const planIds = unique(manifest.plans, "plan")
  requireThat(planIds.size > 0, "Manifest has no plans")
  for (const plan of manifest.plans) {
    relativeFile(plan.path)
    requireThat(isHash(plan.sha256), `Plan hash missing: ${plan.id}`)
    requireThat(["fixture-ui", "simulated-service-ui"].includes(plan.evidenceClass) && nonempty(plan.limitations), `Declare evidence class and limits: ${plan.id}`)
    requireThat(nonempty(plan.definition?.scenario), `Declare plan scenario: ${plan.id}`)
    requireThat(same(plan.screenshots, expectedShots(plan.definition)), `Screenshot catalog differs from plan: ${plan.id}`)
  }
  const cellIds = unique(manifest.cells, "cell")
  requireThat(cellIds.size > 0, "Manifest has no required cells")
  const combinations = new Set()
  for (const cell of manifest.cells) {
    validateEnvironment(cell)
    requireThat(planIds.has(cell.planId), `Unknown cell plan: ${cell.planId}`)
    const combination = JSON.stringify([cell.planId, cell.viewport.width, cell.viewport.height, cell.colorScheme, cell.safeArea && [cell.safeArea.top, cell.safeArea.right, cell.safeArea.bottom, cell.safeArea.left]])
    requireThat(!combinations.has(combination), `Duplicate plan/environment cell: ${cell.id}`)
    combinations.add(combination)
  }
  requireThat(Array.isArray(manifest.inputs) && manifest.inputs.length > 0, "Manifest has no fixture/input hashes")
  const inputs = new Set()
  for (const input of manifest.inputs) {
    relativeFile(input.path)
    requireThat(isHash(input.sha256) && !inputs.has(input.path), `Missing or duplicate input hash: ${input.path}`)
    inputs.add(input.path)
  }
  requireThat(Array.isArray(manifest.runtimeInputRoots) && manifest.runtimeInputRoots.length > 0, "Declare generated runtime inputs")
  manifest.runtimeInputRoots.forEach(relativeFile)
  requireThat(Array.isArray(manifest.runtimeInputs) && manifest.runtimeInputs.length > 0, "Freeze built runtime input hashes")
  const runtimePaths = new Set()
  for (const input of manifest.runtimeInputs) {
    relativeFile(input.path)
    requireThat(isHash(input.sha256) && isHash(input.identitySha256) && ["none", "noir-file-map-paths-v1"].includes(input.normalization) && !runtimePaths.has(input.path), `Invalid or duplicate frozen runtime input: ${input.path}`)
    requireThat(input.normalization !== "none" || input.sha256 === input.identitySha256, `Invalid raw runtime identity: ${input.path}`)
    runtimePaths.add(input.path)
  }
  for (const root of manifest.runtimeInputRoots) requireThat(manifest.runtimeInputs.some((input) => input.path === root || input.path.startsWith(`${root}/`)), `Missing frozen runtime input root: ${root}`)
  unique(manifest.externalGates, "external gate")
  requireThat(manifest.externalGates.length > 0, "Keep external acceptance gates explicit")
  for (const gate of manifest.externalGates) requireThat(nonempty(gate.title) && nonempty(gate.owner), `External gate needs title and owner (TBD if unassigned): ${gate.id}`)
  unique(manifest.assertions, "assertion")
  for (const assertion of manifest.assertions) {
    requireThat(nonempty(assertion.description) && Array.isArray(assertion.cellIds) && assertion.cellIds.length > 0, `Assertion requires a description and cell references: ${assertion.id}`)
    for (const id of assertion.cellIds) requireThat(cellIds.has(id), `Unknown assertion cell: ${id}`)
  }
  validateReconciliation(manifest)
  return manifest
}

export async function freezeManifest(specFile, worktree, approvalFile) {
  const root = await realpath(worktree)
  const spec = await readJson(specFile)
  requireThat(spec.value.sourceApproval === undefined && spec.value.sourceApprovalInput === undefined, "Pass source approval through an external file, never inside the specification")
  const source = gitSource(root)
  let approval
  if (approvalFile) {
    requireThat(spec.value.scope === "final-integrated", "Source approval applies only to final-integrated scope")
    const record = await externalFileRecord(approvalFile)
    const parsed = await readJson(record.path)
    requireThat(parsed.sha256 === record.sha256, "Source approval changed while reading")
    approval = { sourceApproval: parsed.value, sourceApprovalInput: record }
  }
  let reconciliation
  if (spec.value.reconciliationPath !== undefined) {
    const record = await pinnedFile(root, spec.value.reconciliationPath)
    const parsed = await readJson(path.join(root, record.path))
    requireThat(record.sha256 === parsed.sha256, "Reconciliation changed while reading")
    reconciliation = { ...record, data: parsed.value }
  }
  const plans = []
  for (const entry of spec.value.plans) {
    const record = await pinnedFile(root, entry.path)
    const { value: definition } = await readJson(path.join(root, entry.path))
    // Environment comes from the cell; it must not be silently overridden by a plan default.
    for (const key of ["preset", "viewport", "safeArea", "colorScheme", "fixtureTime", "record"]) requireThat(definition[key] === undefined, `Move ${key} from ${entry.path} into audit cells`)
    plans.push({ ...entry, ...record, definition, screenshots: expectedShots(definition) })
  }
  const inputs = []
  for (const file of trackedInputs(root, spec.value.inputPaths)) inputs.push(await pinnedFile(root, file))
  const manifest = { ...spec.value, ...approval, ...(reconciliation ? { reconciliation } : {}), schemaVersion: 1, createdAt: new Date().toISOString(), specification: { path: spec.path, sha256: spec.sha256 }, source, plans, inputs, runtimeInputs: await runtimeInputs(root, spec.value.runtimeInputRoots), cells: expandCells(spec.value) }
  delete manifest.matrices
  delete manifest.inputPaths
  validateManifest(manifest)
  requireThat(same(source, gitSource(root)), "Source changed while freezing the manifest")
  requireThat(same(manifest.runtimeInputs, await runtimeInputs(root, manifest.runtimeInputRoots)), "Runtime inputs changed while freezing the manifest")
  return manifest
}

export async function verifySource(manifest, root) {
  const source = gitSource(root)
  requireThat(source.commit === manifest.source.commit && source.tree === manifest.source.tree, "Worktree does not match the frozen source")
  for (const input of [...manifest.inputs, ...manifest.plans]) {
    const record = await pinnedFile(root, input.path)
    requireThat(record.sha256 === input.sha256, `Changed fixture/plan/input: ${input.path}`)
  }
  return source
}
