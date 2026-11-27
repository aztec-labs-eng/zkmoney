#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const source = dirname(fileURLToPath(import.meta.url))
const oxide = join(repo, "vendor/oxide")
if (!process.argv[2]) throw new Error("Usage: node public-export/build.mjs OUTPUT_DIR")
const output = resolve(process.argv[2])
if (output === repo || output.startsWith(`${repo}${sep}`) || repo.startsWith(`${output}${sep}`)) {
  throw new Error("Output directory must be outside the source checkout")
}
if (existsSync(output)) throw new Error(`Output directory already exists: ${output}`)
const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"))
const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]

function tracked(cwd) {
  return execFileSync("git", ["ls-files", "-z", "--cached"], { cwd }).toString().split("\0").filter(Boolean)
}

function gitRevision(cwd, revision = "HEAD") {
  return execFileSync("git", ["rev-parse", revision], { cwd }).toString().trim()
}

const sourceCommit = gitRevision(repo)
const oxidePin = gitRevision(oxide)
function assertCommittedSources() {
  for (const [cwd, name, commit] of [
    [repo, "Private", sourceCommit],
    [oxide, "Oxide", oxidePin],
  ]) {
    if (gitRevision(cwd) !== commit) throw new Error(`${name} HEAD changed during export`)
    try {
      execFileSync("git", ["diff", "--quiet", "HEAD", "--"], { cwd, stdio: "pipe" })
    } catch {
      throw new Error(`${name} checkout has tracked changes; commit them before exporting`)
    }
  }
  if (gitRevision(repo, "HEAD:vendor/oxide") !== oxidePin) {
    throw new Error("Oxide checkout does not match the private repository pin")
  }
}

assertCommittedSources()

function packageIndex(root, files, prefix) {
  const index = new Map()
  for (const file of files.filter((path) => path.startsWith(prefix) && path.endsWith("/package.json"))) {
    const data = JSON.parse(readFileSync(join(root, file), "utf8"))
    if (index.has(data.name)) throw new Error(`Duplicate package name: ${data.name}`)
    index.set(data.name, { dir: dirname(file), data })
  }
  return index
}

function closure(index, seeds, namespace, skip = {}) {
  const selected = new Set()
  const visit = (name) => {
    if (selected.has(name)) return
    const entry = index.get(name)
    if (!entry) throw new Error(`Missing ${name} in source package graph`)
    selected.add(name)
    for (const field of fields) {
      for (const dependency of Object.keys(entry.data[field] ?? {})) {
        if (!dependency.startsWith(namespace)) continue
        if ((skip[name] ?? []).includes(dependency)) {
          if (field !== "devDependencies") throw new Error(`Excluded non-test dependency: ${name} -> ${dependency}`)
          continue
        }
        visit(dependency)
      }
    }
  }
  seeds.forEach(visit)
  return selected
}

function assertSelection(actual, approved, name) {
  const extra = [...actual].filter((entry) => !approved.includes(entry))
  const missing = approved.filter((entry) => !actual.has(entry))
  if (extra.length || missing.length) {
    throw new Error(`${name} closure changed. Extra: ${extra.join(", ") || "none"}; missing: ${missing.join(", ") || "none"}`)
  }
}

function copyFile(root, path, destination = path) {
  const from = join(root, path)
  const to = join(output, destination)
  mkdirSync(dirname(to), { recursive: true })
  if (lstatSync(from).isSymbolicLink()) cpSync(from, to, { recursive: false, dereference: false })
  else cpSync(from, to, { preserveTimestamps: false })
}

function under(path, roots) {
  return roots.some((root) => path === root || path.startsWith(`${root}/`))
}

const privateFiles = tracked(repo)
const oxideFiles = tracked(oxide)
const privateFileSet = new Set(privateFiles)
function assertTrackedOverlay(dir = join(source, "overlay"), prefix = "public-export/overlay") {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(prefix, entry.name)
    if (entry.isDirectory()) assertTrackedOverlay(join(dir, entry.name), path)
    else if (!privateFileSet.has(path)) throw new Error(`Untracked overlay file: ${path}`)
  }
}
assertTrackedOverlay()
const walletIndex = packageIndex(repo, privateFiles, "packages/")
const oxideIndex = packageIndex(oxide, oxideFiles, "yarn-project/")
const wallet = closure(walletIndex, [...manifest.walletSeeds, "@obsidion/metrics-policy", "@obsidion/oxide-build"], "@obsidion/", manifest.excludedTestDependencies)
const oxidePackages = closure(oxideIndex, manifest.oxideSeeds, "@oxide/")
assertSelection(wallet, manifest.walletPackages, "Wallet")
assertSelection(oxidePackages, manifest.oxidePackages, "Oxide")

const walletRoots = [...wallet].map((name) => walletIndex.get(name).dir)
walletRoots.push("packages/web-wallet-desktop")
const oxideRoots = [...oxidePackages].map((name) => oxideIndex.get(name).dir)
oxideRoots.push(...manifest.oxideSourceRoots)

mkdirSync(output, { recursive: true })

const privatePackage = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"))
const projectFiles = [
  ".nvmrc",
  "scripts/update_versions.sh",
  "scripts/passkeys/assert-target.mjs",
  "test/fixtures/mskPrfParity.json",
]
const privateTestRoots = [
  "packages/web-wallet/e2e",
  "packages/sdk/test/sandbox",
  "packages/sdk/test/shared-stack",
  "packages/sdk/test/lightnode",
  "packages/front-core/test/e2e/metadataMigration",
]
const privateTestFiles = new Set([
  "packages/web-wallet/playwright.config.ts",
  "packages/sdk/vitest.sandbox.config.ts",
  "packages/sdk/vitest.sandbox.parallel.config.ts",
  "packages/sdk/vitest.relayer.config.ts",
  "packages/sdk/vitest.lightnode.config.ts",
  "packages/front-core/vitest.e2e.config.ts",
  "packages/front-core/vitest.l1.config.ts",
])
function omitPrivateTest(path) {
  if (under(path, privateTestRoots) || privateTestFiles.has(path)) return true
  if (path.startsWith("packages/sdk/") && /\.(sandbox|relayer)\.test\.ts$/.test(path)) return true
  if (path.startsWith("packages/front-core/") && /\.(e2e|l1\.test)\.ts$/.test(path)) return true
  if ((path.startsWith("packages/web-wallet/test/") || path.startsWith("packages/sdk/test/")) && /\.(ts|tsx|mjs|js)$/.test(path)) {
    const contents = readFileSync(join(repo, path), "utf8")
    return /@obsidion\/(account-service|e2e-harness|l1-sim|zkmoney-api)/.test(contents) ||
      (path.startsWith("packages/web-wallet/test/") && /\.\.\/\.\.\/backend\//.test(contents))
  }
  return false
}
// The wallet packages' agent docs link to docs/conventions/wallet-architecture.md, which is not exported.
const agentDocLink = /^packages\/[^/]+\/(CLAUDE|AGENTS)\.md$/
for (const path of privateFiles) {
  if (agentDocLink.test(path)) continue
  if ((under(path, walletRoots) || projectFiles.includes(path)) && !omitPrivateTest(path)) copyFile(repo, path)
}

const oxideCommon = [
  ".gitignore",
  "aztec-toolchain.sh",
  "noir-projects/bootstrap.sh",
  "yarn-project/tsconfig.base.json",
  "yarn-project/.gitignore",
]
for (const path of oxideFiles) {
  if (under(path, oxideRoots) || oxideCommon.includes(path)) copyFile(oxide, path, `vendor/oxide/${path}`)
}

function copyOverlay(dir, prefix = "") {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(prefix, entry.name)
    if (entry.isDirectory()) copyOverlay(join(dir, entry.name), path)
    else copyFile(join(source, "overlay"), path)
  }
}
copyOverlay(join(source, "overlay"))

for (const [name, excluded] of Object.entries(manifest.excludedTestDependencies)) {
  const path = join(output, walletIndex.get(name).dir, "package.json")
  const data = JSON.parse(readFileSync(path, "utf8"))
  for (const dependency of excluded) delete data.devDependencies[dependency]
  if (name === "@obsidion/web-wallet") {
    for (const script of Object.keys(data.scripts)) {
      if (script.startsWith("test:e2e") || script.startsWith("sandbox:") || script === "test:iac:viewer") delete data.scripts[script]
    }
  }
  if (name === "@obsidion/front-core") {
    for (const script of Object.keys(data.scripts)) if (script.startsWith("test:e2e") || script === "test:l1") delete data.scripts[script]
  }
  if (name === "@obsidion/sdk") {
    for (const script of ["test:sandbox", "test:sandbox:parallel", "test:paylink-relayer", "typecheck:shared-e2e"]) delete data.scripts[script]
  }
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
}

const packagePaths = [...wallet].filter((name) => name !== "@obsidion/auth-web").map((name) => walletIndex.get(name).dir)
const oxidePaths = [...oxidePackages].map((name) => `vendor/oxide/${oxideIndex.get(name).dir}`)
writeFileSync(join(output, "pnpm-workspace.yaml"), `packages:\n${[...packagePaths, ...oxidePaths].sort().map((path) => `  - ${path}`).join("\n")}\n`)

const aztecVersion = walletIndex.get("@obsidion/web-wallet").data.dependencies["@aztec-labs/aztec.js"]
const scripts = Object.fromEntries(manifest.publicRootScripts.map((name) => {
  const value = privatePackage.scripts[name]
  if (!value) throw new Error(`Missing private root script: ${name}`)
  return [name, name === "build-contracts" ? `VERSION=${aztecVersion} ${value}` : value]
}))
scripts["build:relayer"] = "node scripts/build-oxide-relayer.mjs"
scripts["build:resolver"] = "pnpm --filter @obsidion/resolver-service... --filter '!@oxide/*' -r --if-present run build"
scripts["build:oxide-circuits"] = "scripts/build-oxide-circuits.sh"
const rootPackage = {
  name: "zkmoney-public",
  version: privatePackage.version,
  private: true,
  scripts,
  engines: privatePackage.engines,
  packageManager: privatePackage.packageManager,
  pnpm: {
    neverBuiltDependencies: privatePackage.pnpm.neverBuiltDependencies,
    peerDependencyRules: privatePackage.pnpm.peerDependencyRules,
    overrides: privatePackage.pnpm.overrides,
  },
  devDependencies: {
    typescript: privatePackage.devDependencies.typescript,
    "@aztec-labs/builder": aztecVersion.replace(/^v/, ""),
  },
  license: "MIT",
}
function lockRootPackage() {
  writeFileSync(join(output, "package.json"), `${JSON.stringify(rootPackage, null, 2)}\n`)
  execFileSync("pnpm", ["install", "--lockfile-only", "--ignore-scripts"], { cwd: output, stdio: "inherit" })
}
copyFile(repo, "pnpm-lock.yaml")
lockRootPackage()
// pnpm refuses a patch for a package the install never reaches, such as a deploy tool's dependency,
// so a patch ships only when the public lockfile holds its package.
const lockedPackages = new Set(
  readFileSync(join(output, "pnpm-lock.yaml"), "utf8").split("\n").map((line) => /^  '?([^'\s(]+)'?:$/.exec(line)?.[1]),
)
const publicPatches = Object.entries(privatePackage.pnpm.patchedDependencies ?? {}).filter(([key]) => {
  if (lockedPackages.has(key)) return true
  console.log(`Not exporting the ${key} patch: the public install does not reach it`)
  return false
})
// The same for an override scoped to a parent package, such as a pin for a test harness's dependencies: it ships
// only when the public lockfile holds the parent.
const lockedNames = new Set(
  [...lockedPackages].filter((id) => id?.lastIndexOf("@") > 0).map((id) => id.slice(0, id.lastIndexOf("@"))),
)
const overrides = Object.entries(privatePackage.pnpm.overrides ?? {})
const publicOverrides = overrides.filter(([key]) => {
  if (!key.includes(">")) return true
  const parent = key.split(">")[0].replace(/(.)@.*$/, "$1")
  if (lockedNames.has(parent)) return true
  console.log(`Not exporting the ${key} override: the public install does not reach ${parent}`)
  return false
})
if (publicPatches.length || publicOverrides.length < overrides.length) {
  for (const [, path] of publicPatches) copyFile(repo, path)
  if (publicPatches.length) rootPackage.pnpm.patchedDependencies = Object.fromEntries(publicPatches)
  rootPackage.pnpm.overrides = Object.fromEntries(publicOverrides)
  lockRootPackage()
}

assertCommittedSources()
assertTrackedOverlay()
const report = {
  source: sourceCommit,
  oxidePin,
  walletPackages: [...wallet].sort(),
  oxidePackages: [...oxidePackages].sort(),
  oxideSourceRoots: manifest.oxideSourceRoots,
}
writeFileSync(join(output, "EXPORT-MANIFEST.json"), `${JSON.stringify(report, null, 2)}\n`)
console.log(`Exported ${privateFiles.filter((path) => (under(path, walletRoots) || projectFiles.includes(path)) && !omitPrivateTest(path)).length} private files and ${oxideFiles.filter((path) => under(path, oxideRoots) || oxideCommon.includes(path)).length} Oxide files to ${relative(repo, output)}`)
console.log(`Oxide ${oxidePin}`)
