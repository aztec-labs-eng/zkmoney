import { compileProfile } from "./profiles.mjs"
import { realpath } from "node:fs/promises"
import { same } from "./catalog.mjs"
import { gitSource, hash, jsonBytes, readJson, requireThat, runtimeIdentities, runtimeInputs } from "./io.mjs"

export async function compareRuntime({ specFile, profile, worktree, compareWorktree }) {
  requireThat(Boolean(specFile) !== Boolean(profile), "Choose exactly one of --spec or --profile")
  const specification = profile ? await compileProfile(worktree, profile) : await readJson(specFile)
  const roots = await Promise.all([worktree, compareWorktree].map((root) => realpath(root)))
  requireThat(roots[0] !== roots[1], "Compare two independent worktree roots")
  const snapshots = []
  for (const root of roots) {
    const sourceBefore = gitSource(root)
    const inputs = await runtimeInputs(root, specification.value.runtimeInputRoots)
    const sourceAfter = gitSource(root)
    const after = await runtimeInputs(root, specification.value.runtimeInputRoots)
    snapshots.push({ worktree: root, sourceBefore, sourceAfter, inputs, stable: same(sourceBefore, sourceAfter) && same(inputs, after), runtimeIdentitySha256: hash(jsonBytes(runtimeIdentities(inputs))) })
  }
  const [owner, other] = snapshots
  const sameSource = owner.sourceBefore.commit === other.sourceBefore.commit && owner.sourceBefore.tree === other.sourceBefore.tree
  const a = new Map(runtimeIdentities(owner.inputs).map((entry) => [entry.path, entry]))
  const b = new Map(runtimeIdentities(other.inputs).map((entry) => [entry.path, entry]))
  const differences = [...new Set([...a.keys(), ...b.keys()])].sort().filter((file) => !same(a.get(file), b.get(file))).map((file) => ({ path: file, owner: a.get(file) ?? null, other: b.get(file) ?? null }))
  return {
    schemaVersion: 1, scope: "runtime preflight only; no capture or acceptance", generatedAt: new Date().toISOString(),
    specification: { path: specification.path, sha256: specification.sha256 },
    ok: sameSource && snapshots.every((snapshot) => snapshot.stable) && differences.length === 0,
    sameSource, snapshots, differences,
    limitation: "Noir file_map diagnostic paths are excluded only from comparison identities; both raw input sets are retained. All other declared input bytes must match. This preflight does not approve the source or freeze a final capture catalog.",
  }
}
