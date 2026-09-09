#!/usr/bin/env node
// Compiles the retired contract versions listed in
// packages/contracts/src/artifacts/vendored/versions.json, the same way the live ones are
// compiled: from source, at build time, into the gitignored target/. Each entry names an
// immutable commit of a submodule and a package inside it; the package is compiled from a
// throwaway worktree at that commit, the class id of the result must equal the entry's, and the
// tracked wrapper modules plus the table in vendored/index.ts are regenerated from the list.
// `source.submodule` is a submodule path, or "." for a commit of this repository itself.
//
//   node scripts/build_vendored_artifacts.mjs [--force]   # compile missing entries, regenerate
//   node scripts/build_vendored_artifacts.mjs --generate   # regenerate wrappers + index only
//
// Output per entry: packages/contracts/src/artifacts/target/vendored-<package>-<sha8>/<artifact>,
// which CI caches and ships between jobs with the rest of target/.

import { execFileSync, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const VENDORED_DIR = path.join(REPO_ROOT, "packages/contracts/src/artifacts/vendored")
const TARGET_DIR = path.join(REPO_ROOT, "packages/contracts/src/artifacts/target")
export const VERSIONS_PATH = path.join(VENDORED_DIR, "versions.json")

export const readVersions = () => JSON.parse(readFileSync(VERSIONS_PATH, "utf8"))
export const outputName = (e) =>
  `vendored-${path.basename(e.source.package)}-${e.source.sha.slice(0, 8)}`
const outputDir = (e) => path.join(TARGET_DIR, outputName(e))
const outputFile = (e) => path.join(outputDir(e), e.source.artifact)

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: "pipe", encoding: "utf8", ...opts }).trim()

/** The `VERSION` build_contracts.sh exports to `aztec compile`, read from the tree being compiled when it has one. */
function contractsVersion(worktree) {
  for (const root of [worktree, REPO_ROOT]) {
    const file = path.join(root, "package.json")
    if (!existsSync(file)) continue
    const match = JSON.parse(readFileSync(file, "utf8")).scripts?.["update-versions"]?.match(
      /--newVersion (\S+)/,
    )
    if (match) return match[1]
  }
  throw new Error("cannot determine VERSION for aztec compile")
}

/** The `aztec` binary of the requested toolchain release; a mismatch fails rather than compiling a different class. */
function aztecBinary(version) {
  const pinned = path.join(homedir(), ".aztec/versions", version, "bin/aztec")
  if (existsSync(pinned)) return pinned
  const onPath = spawnSync("aztec", ["--version"], { encoding: "utf8" })
  if (onPath.status === 0 && onPath.stdout.trim() === version) return "aztec"
  throw new Error(`aztec toolchain ${version} is not installed (run: VERSION=${version} aztec-up)`)
}

async function classIdOf(artifactPath) {
  const stdlib = path.join(REPO_ROOT, "packages/contracts/node_modules/@aztec/stdlib/dest")
  const { loadContractArtifact } = await import(pathToFileURL(path.join(stdlib, "abi/index.js")))
  const { getContractClassFromArtifact } = await import(
    pathToFileURL(path.join(stdlib, "contract/index.js"))
  )
  const artifact = loadContractArtifact(JSON.parse(readFileSync(artifactPath, "utf8")))
  return (await getContractClassFromArtifact(artifact)).id.toString().toLowerCase()
}

const sourceRepo = (e) => path.join(REPO_ROOT, e.source.submodule)

function ensureCommit(submodule, sha) {
  const git = ["-C", path.join(REPO_ROOT, submodule)]
  if (spawnSync("git", [...git, "cat-file", "-e", `${sha}^{commit}`]).status === 0) return
  if (submodule === ".") run("git", [...git, "fetch", "--no-tags", "origin", sha])
  // CI clones the private submodule through a PAT-rewritten remote; a plain fetch works elsewhere.
  const pat = process.env.OXIDE_PAT
  const rewrite = pat
    ? [
        "-c",
        `url.https://${pat}@github.com/aztec-labs-eng/.insteadOf=git@github.com:aztec-labs-eng/`,
      ]
    : []
  run("git", [...rewrite, ...git, "fetch", "--no-tags", "origin", sha])
}

/** Compiles one entry into target/ and returns the class id of what it produced. */
export async function compileEntry(e) {
  const submoduleDir = sourceRepo(e)
  ensureCommit(e.source.submodule, e.source.sha)
  const worktree = mkdtempSync(path.join(tmpdir(), "vendored-"))
  rmSync(worktree, { recursive: true, force: true })
  run("git", ["-C", submoduleDir, "worktree", "add", "--detach", worktree, e.source.sha])
  const nested = e.source.submodule === "." ? checkoutSubmodules(worktree) : []
  try {
    const pkgDir = path.join(worktree, e.source.package)
    const aztec = aztecBinary(e.aztecVersion)
    console.log(`compiling ${e.source.package} @ ${e.source.sha.slice(0, 8)} with ${aztec}`)
    execFileSync(aztec, ["compile", "--silence-warnings", ...(e.compileFlags ?? [])], {
      cwd: pkgDir,
      stdio: "inherit",
      env: { ...process.env, VERSION: contractsVersion(worktree) },
    })
    const produced = path.join(pkgDir, "target", e.source.artifact)
    if (!existsSync(produced))
      throw new Error(`${e.source.package} did not produce ${e.source.artifact}`)
    mkdirSync(outputDir(e), { recursive: true })
    writeFileSync(outputFile(e), readFileSync(produced))
  } finally {
    for (const n of nested) run("git", ["-C", n.repo, "worktree", "remove", "--force", n.dir])
    run("git", ["-C", submoduleDir, "worktree", "remove", "--force", worktree])
  }
  return classIdOf(outputFile(e))
}

/**
 * A commit of this repository pins its submodules by gitlink; our contracts path-depend into
 * vendor/oxide, so each pinned submodule is materialised as a nested worktree of the submodule
 * repository already present in this checkout. Returns what to remove afterwards.
 */
function checkoutSubmodules(worktree) {
  const listing = spawnSync(
    "git",
    ["-C", worktree, "config", "-f", ".gitmodules", "--get-regexp", "path"],
    {
      encoding: "utf8",
    },
  )
  if (listing.status !== 0) return []
  const nested = []
  for (const line of listing.stdout.trim().split("\n").filter(Boolean)) {
    const rel = line.split(/\s+/)[1]
    const sha = run("git", ["-C", worktree, "rev-parse", `HEAD:${rel}`])
    ensureCommit(rel, sha)
    const repo = path.join(REPO_ROOT, rel)
    const dir = path.join(worktree, rel)
    rmSync(dir, { recursive: true, force: true })
    run("git", ["-C", repo, "worktree", "add", "--detach", dir, sha])
    nested.push({ repo, dir })
  }
  return nested
}

const wrapperStem = (e) => `${path.basename(e.source.package)}-${e.source.sha.slice(0, 8)}`

/** Tracked modules: one two-line wrapper per entry and the table `@obsidion/contracts/vendored` exports. */
export function generateModules(entries) {
  for (const f of readdirSync(VENDORED_DIR)) {
    if (f.endsWith(".ts") && f !== "index.ts") rmSync(path.join(VENDORED_DIR, f))
  }
  for (const e of entries) {
    writeFileSync(
      path.join(VENDORED_DIR, `${wrapperStem(e)}.ts`),
      `import artifact from "../target/${outputName(e)}/${
        e.source.artifact
      }" with { type: "json" }\nexport default artifact\n`,
    )
  }
  const rows = entries
    .map(
      (e) =>
        `  // ${e.source.submodule} ${e.source.sha.slice(0, 8)} ${e.source.package}${
          e.note ? ` (${e.note})` : ""
        }\n` +
        `  "${e.classId.toLowerCase()}": {\n` +
        `    family: "${e.family}",\n` +
        `    interfaceId: "${e.interfaceId}",\n` +
        `    load: () => import("./${wrapperStem(e)}.js"),\n` +
        `  },`,
    )
    .join("\n")
  writeFileSync(
    path.join(VENDORED_DIR, "index.ts"),
    `// Generated from ./versions.json by scripts/build_vendored_artifacts.mjs — do not edit.
//
// Retired contract versions, one lazy import per class id. Reachable only through the
// \`@obsidion/contracts/vendored\` subpath (the package index never imports this table), and a
// composition root opts in with \`registerVendoredArtifacts(VENDORED_ARTIFACTS)\`. The artifacts
// themselves are compiled at build time from the pinned sources into target/.
import type { VendoredArtifactTable } from "../../services/vendoredArtifacts.js"

export const VENDORED_ARTIFACTS: VendoredArtifactTable = {
${rows}
}
`,
  )
}

export async function buildVendored({ force = false } = {}) {
  const entries = readVersions()
  for (const e of entries) {
    const expected = e.classId.toLowerCase()
    if (!force && existsSync(outputFile(e))) {
      console.log(`have ${outputName(e)}`)
      continue
    }
    const actual = await compileEntry(e)
    if (actual !== expected) {
      rmSync(outputDir(e), { recursive: true, force: true })
      throw new Error(
        `${e.source.package} @ ${e.source.sha.slice(
          0,
          8,
        )} compiled to class ${actual}, versions.json says ${expected}`,
      )
    }
    console.log(`built ${outputName(e)} = ${actual}`)
  }
  generateModules(entries)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2))
  if (args.has("--generate")) generateModules(readVersions())
  else await buildVendored({ force: args.has("--force") })
}
