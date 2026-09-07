import { spawn } from "node:child_process"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { same, validateManifest, verifySource, WALLET } from "./catalog.mjs"
import { fileRecord, readJson, requireThat, runtimeInputs, runtimeIdentities, writeNewJson } from "./io.mjs"

export async function runCell({ manifestFile, cellId, worktree, output, port, browserCache }) {
  const catalog = await readJson(manifestFile)
  const manifest = validateManifest(catalog.value)
  const cell = manifest.cells.find((item) => item.id === cellId)
  requireThat(cell, `Unknown cell: ${cellId}`)
  requireThat(Number.isInteger(port) && port >= 1024 && port <= 65535, "Supply a dedicated capture port")
  const plan = manifest.plans.find((item) => item.id === cell.planId)
  const root = await realpath(worktree)
  const sourceBefore = await verifySource(manifest, root)
  const before = await runtimeInputs(root, manifest.runtimeInputRoots)
  requireThat(same(runtimeIdentities(before), runtimeIdentities(manifest.runtimeInputs)), "Compiled runtime inputs differ from the frozen manifest")
  const startedAt = new Date().toISOString()
  const captureRoot = path.join(output, "capture")
  const args = [path.join(root, WALLET, "scripts/ui-capture/capture.mjs"), "--plan", path.join(root, plan.path), "--viewport", `${cell.viewport.width}x${cell.viewport.height}`, "--color-scheme", cell.colorScheme, "--fixture-time", manifest.fixtureTime, "--output-dir", captureRoot, "--port", String(port)]
  if (cell.safeArea) args.push("--safe-area", [cell.safeArea.top, cell.safeArea.right, cell.safeArea.bottom, cell.safeArea.left].join(","))
  if (cell.record) args.push("--record")
  if (browserCache) args.push("--browser-cache", browserCache)
  const receipt = { schemaVersion: 1, cellId, manifestSha256: catalog.sha256, scope: manifest.scope, plan: { path: plan.path, sha256: plan.sha256 }, sourceInputs: manifest.inputs, startedAt, worktree: { path: root, sourceBefore }, command: { executable: process.execPath, args }, runtimeInputs: { before } }
  // This exclusive file reserves a new output root before the capture harness can write.
  await writeNewJson(path.join(output, "audit-start.json"), receipt)
  try {
    receipt.exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: path.join(root, WALLET), stdio: "inherit" })
      child.once("error", reject)
      child.once("exit", (code, signal) => resolve(signal ? `signal:${signal}` : code))
    })
    receipt.worktree.sourceAfter = await verifySource(manifest, root)
    receipt.runtimeInputs.after = await runtimeInputs(root, manifest.runtimeInputRoots)
    requireThat(same(before, receipt.runtimeInputs.after), "Compiled runtime inputs changed during capture")
    const reportPath = path.join(captureRoot, `${cell.viewport.width}x${cell.viewport.height}`, "report.json")
    receipt.report = await fileRecord(reportPath)
    const { value: report } = await readJson(reportPath)
    receipt.media = []
    for (const item of [...report.screenshots, ...report.videos]) {
      const record = await fileRecord(item.file)
      requireThat(record.path.startsWith(`${await realpath(captureRoot)}${path.sep}`), "Capture media escaped its output root")
      receipt.media.push(record)
    }
  } catch (error) {
    receipt.error = String(error)
  }
  receipt.finishedAt = new Date().toISOString()
  await writeNewJson(path.join(output, "audit-run.json"), receipt)
  return receipt
}
