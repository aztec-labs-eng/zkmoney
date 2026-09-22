#!/usr/bin/env node

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const packageRoot = resolve(repoRoot, "packages")
const mobileRoot = resolve(packageRoot, "mobile")

const globalFiles = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
])
const globalPrefixes = ["patches/", "test/fixtures/"]
// The planner, its executor and the graph guard decide what every selected task runs, so a change
// to one of them is exercised across the whole non-mobile graph.
const plannerFiles = new Set([
  "scripts/check-package-graph.mjs",
  "scripts/ci-plan.mjs",
  "scripts/run-ci-plan.mjs",
])
// GitHub automation only runs the repository invariants: it never widens package or environment
// selection, and CODEOWNERS review protects it instead. Developer tooling with no product output
// and harnesses whose workflows trigger on their own paths are classified the same way.
const repositoryOnlyPrefixes = [".github/", "scripts/passkeys/"]
const repositoryOnlyFiles = new Set([
  ".editorconfig",
  ".gitignore",
  ".nvmrc",
  ".prettierignore",
  ".prettierrc",
  ".prettierrc.json",
  "scripts/ci-plan.test.mjs",
  "scripts/nuke-and-rebuild.sh",
  "scripts/reorg-l1.mjs",
  "scripts/update_versions.sh",
  "scripts/verify-core-isolation.mjs",
])

const bundledDocumentationPrefixes = ["packages/desktop-download-web/content/"]
const bundledDocumentationFiles = new Set([
  "packages/web-wallet-desktop/HOW-IT-WORKS.md",
  "packages/web-wallet-desktop/USER-GUIDE.md",
])
const documentationPrefixes = ["docs/"]

const isDocumentation = (path) =>
  !bundledDocumentationPrefixes.some((prefix) => path.startsWith(prefix)) &&
  !bundledDocumentationFiles.has(path) &&
  (path.endsWith(".md") ||
    path.endsWith(".mdx") ||
    documentationPrefixes.some((prefix) => path.startsWith(prefix)))

// Mobile pins its own lockfile, so the root pnpm-lock.yaml selects neither mobile target.
const externalTargets = [
  {
    name: "mobile-native",
    prefixes: [
      "packages/mobile/aztec/bb-rn.js/",
      "packages/mobile/bb-rn-tester/",
      "packages/mobile/aztec/foundation/",
    ],
    paths: ["packages/contracts/contracts/alpha/alpha_account/Nargo.toml"],
  },
  {
    name: "mobile",
    prefix: "packages/mobile/",
    paths: ["scripts/check-theme-drift.sh"],
  },
  {
    name: "iac",
    prefix: "iac/",
    paths: ["scripts/deployctl"],
  },
  { name: "desktop", prefix: "packages/web-wallet-desktop/" },
]

const matchesInput = (input, path) =>
  input.path === path ||
  input.paths?.includes(path) ||
  (input.prefix && path.startsWith(input.prefix)) ||
  input.prefixes?.some((prefix) => path.startsWith(prefix))

// These are build boundaries outside a package directory, not product domains. Keeping the
// mapping at the package seam lets pnpm derive every downstream consumer from the real graph. The
// sandbox bring-up scripts seed the e2e capability owner the same way: they are inputs to that
// environment and to nothing else.
const externalPackageInputs = [
  { path: ".dockerignore", package: "@obsidion/backend" },
  { path: "vendor/oxide", prefix: "vendor/oxide/", package: "@obsidion/oxide-build" },
  { path: "scripts/build-oxide-tee.mjs", package: "@obsidion/oxide-build" },
  { path: "scripts/build_contracts.sh", package: "@obsidion/contracts" },
  { path: "scripts/codegen.sh", package: "@obsidion/contracts" },
  { path: "scripts/transform-artifact.js", package: "@obsidion/contracts" },
  {
    path: "packages/web-wallet-desktop/HOW-IT-WORKS.md",
    package: "@obsidion/desktop-download-web",
  },
  {
    path: "packages/web-wallet-desktop/USER-GUIDE.md",
    package: "@obsidion/desktop-download-web",
  },
  { path: "scripts/dev-env", prefix: "scripts/dev-env/", package: "@obsidion/ci-sandbox-e2e" },
  { path: "scripts/build-oxide-resolver-circuit.sh", package: "@obsidion/ci-sandbox-e2e" },
  { path: "scripts/snapshot-v4.sh", package: "@obsidion/ci-sandbox-e2e" },
  { path: "scripts/v4-sandbox-e2e.patch", package: "@obsidion/ci-sandbox-e2e" },
]

// Graph-only owners: an environment-backed suite runs when its owner is affected.
const capabilityOwners = {
  postgres: "@obsidion/ci-postgres",
  launchCampaign: "@obsidion/ci-launch-campaign",
  sandboxSdk: "@obsidion/ci-sandbox-sdk",
  sandboxFpc: "@obsidion/ci-sandbox-fpc",
  sandboxE2e: "@obsidion/ci-sandbox-e2e",
  sandboxFrontCore: "@obsidion/ci-sandbox-front-core",
  driftPaylink: "@obsidion/ci-drift-paylink",
  mobileUnit: "@obsidion/ci-mobile-unit",
}

// Heavyweight prerequisites a job installs when these reach the build closure.
const requiredPackages = {
  oxide: "@obsidion/oxide-build",
  contractArtifacts: "@obsidion/contracts",
}

// pnpm selects nothing, without error, for a filter naming an unknown package. A stale name here
// would therefore plan nothing for its input, so every name the planner uses must exist.
export function assertNamedPackagesExist(projects) {
  const known = new Set(projects.map(({ name }) => name))
  const named = [
    ...externalPackageInputs.map(({ package: name }) => name),
    ...Object.values(capabilityOwners),
    ...Object.values(requiredPackages),
  ]
  const missing = [...new Set(named)].filter((name) => !known.has(name)).sort()
  if (missing.length > 0) {
    throw new Error(`planner names packages missing from the workspace: ${missing.join(", ")}`)
  }
}

let workspaceCache

const normalizePath = (path) => path.replaceAll(sep, "/").replace(/^\.\//, "")

function run(command, args) {
  return execFileSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })
}

function parseJsonList(raw) {
  if (!raw.trim()) return []
  const parsed = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed : [parsed]
}

export function workspaceProjects() {
  if (workspaceCache) return workspaceCache
  const listed = parseJsonList(run("pnpm", ["-r", "--depth", "-1", "list", "--json"]))
  workspaceCache = listed
    .filter(({ name, path }) => name && path)
    .map(({ name, path }) => {
      const root = resolve(path)
      const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"))
      return {
        name,
        root,
        path: normalizePath(relative(repoRoot, root)),
        manifest,
      }
    })
  return workspaceCache
}

export function nonMobileProjects(projects = workspaceProjects()) {
  return projects
    .filter(
      ({ root }) =>
        (root === packageRoot || root.startsWith(`${packageRoot}${sep}`)) &&
        root !== mobileRoot &&
        !root.startsWith(`${mobileRoot}${sep}`),
    )
    .sort((a, b) => a.path.localeCompare(b.path))
}

function gitFiles(args) {
  return run("git", [...args, "-z"])
    .split("\0")
    .filter(Boolean)
    .map(normalizePath)
}

export function changedFiles({ base, workingTree, files = [] } = {}) {
  const changed = new Set(files.map(normalizePath))
  const includeWorkingTree = workingTree ?? (!base && files.length === 0)
  if (base) {
    for (const path of gitFiles([
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=ACMRD",
      `${base}...HEAD`,
    ])) {
      changed.add(path)
    }
  }
  if (includeWorkingTree) {
    for (const args of [
      ["diff", "--name-only", "--no-renames", "--diff-filter=ACMRD"],
      ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=ACMRD"],
      ["ls-files", "--others", "--exclude-standard"],
    ]) {
      for (const path of gitFiles(args)) changed.add(path)
    }
  }
  return [...changed].sort()
}

export const PAGE_BUDGET = 300

async function listPullRequestFiles({ github, context }, pullNumber) {
  const items = await github.paginate(github.rest.pulls.listFiles, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    pull_number: pullNumber,
    per_page: 100,
  })
  return githubFilePaths(items)
}

function githubFilePaths(items) {
  const paths = new Set()
  for (const { filename, previous_filename: previousFilename } of items) {
    // The API represents a rename as one item. Both package owners are affected: the new owner
    // gained code and the old owner lost it, so treating only `filename` could skip the latter.
    if (previousFilename) paths.add(previousFilename)
    paths.add(filename)
  }
  return [...paths]
}

/** Return null when the event diff cannot be established completely; callers fail open. */
export async function githubChangedFiles({ github, context }) {
  if (context.eventName === "pull_request") {
    const files = await listPullRequestFiles(
      { github, context },
      context.payload.pull_request.number,
    )
    return files.length >= PAGE_BUDGET ? null : files
  }

  if (context.eventName === "workflow_dispatch") {
    try {
      const { data: pullRequests } = await github.rest.repos.listPullRequestsAssociatedWithCommit({
        owner: context.repo.owner,
        repo: context.repo.repo,
        commit_sha: context.sha,
      })
      const pullRequest = pullRequests.find(
        ({ state, head }) => state === "open" && head.sha === context.sha,
      )
      if (!pullRequest) return null
      const files = await listPullRequestFiles({ github, context }, pullRequest.number)
      return files.length >= PAGE_BUDGET ? null : files
    } catch {
      return null
    }
  }

  try {
    const before = context.payload.before
    if (!before || /^0+$/.test(before)) return null
    const { data: comparison } = await github.rest.repos.compareCommitsWithBasehead({
      owner: context.repo.owner,
      repo: context.repo.repo,
      basehead: `${before}...${context.payload.after}`,
    })
    const files = githubFilePaths(comparison.files ?? [])
    return files.length >= PAGE_BUDGET ? null : files
  } catch {
    return null
  }
}

export async function createGithubPlan({ github, context }) {
  const files = await githubChangedFiles({ github, context })
  return files
    ? createPlan({ files, workingTree: false })
    : createPlan({ files: [], workingTree: false, all: true })
}

const outputNames = {
  packageTasks: "package_tasks",
  repoChecks: "repo_checks",
  postgres: "postgres",
  launchCampaign: "launch_campaign",
  sandbox: "sandbox",
  sandboxSdk: "sandbox_sdk",
  sandboxFpc: "sandbox_fpc",
  sandboxE2e: "sandbox_e2e",
  sandboxFrontCore: "sandbox_front_core",
  driftPaylink: "drift_paylink",
  mobileUnit: "mobile_unit",
  mobileNative: "mobile_native",
  iac: "iac",
  desktop: "desktop",
}

export function emitGithubOutputs(plan, core) {
  core.setOutput("plan", JSON.stringify(plan))
  for (const [capability, output] of Object.entries(outputNames)) {
    core.setOutput(output, plan.capabilities[capability] ? "true" : "false")
  }
  core.setOutput("requires_oxide", plan.requirements.oxide ? "true" : "false")
  core.setOutput(
    "requires_contract_artifacts",
    plan.requirements.contractArtifacts ? "true" : "false",
  )

  core.info(`direct packages: ${plan.directPackages.join(", ") || "none"}`)
  core.info(`affected packages: ${plan.affectedPackages.join(", ") || "none"}`)
  core.info(`external targets: ${plan.externalTargets.join(", ") || "none"}`)
  core.info(
    `capabilities: ${
      Object.entries(plan.capabilities)
        .filter(([, enabled]) => enabled)
        .map(([name]) => name)
        .join(", ") || "none"
    }`,
  )
  return plan
}

export async function planGithub({ github, context, core }) {
  return emitGithubOutputs(await createGithubPlan({ github, context }), core)
}

function externalInputOwner(path) {
  return externalPackageInputs.find((input) => matchesInput(input, path))?.package
}

export function classifyFiles(files, projects = nonMobileProjects()) {
  const owners = [...projects].sort((a, b) => b.root.length - a.root.length)
  const directPackages = new Set()
  const selectedExternalTargets = new Set()
  const packageFiles = []
  const workspaceGlobalFiles = []
  const documentationFiles = []
  const repositoryFiles = []
  const outsideWorkspaceFiles = []

  for (const path of files) {
    if (isDocumentation(path)) {
      documentationFiles.push(path)
      continue
    }

    const matchedExternalTargets = externalTargets.filter((target) => matchesInput(target, path))
    for (const target of matchedExternalTargets) selectedExternalTargets.add(target.name)

    if (
      globalFiles.has(path) ||
      globalPrefixes.some((prefix) => path.startsWith(prefix)) ||
      plannerFiles.has(path)
    ) {
      workspaceGlobalFiles.push(path)
      continue
    }

    const absolute = resolve(repoRoot, path)
    const owner = owners.find(
      (project) => absolute === project.root || absolute.startsWith(`${project.root}${sep}`),
    )
    if (owner) {
      directPackages.add(owner.name)
      packageFiles.push({ path, package: owner.name })
      continue
    }

    const externalOwner = externalInputOwner(path)
    if (externalOwner) {
      directPackages.add(externalOwner)
      packageFiles.push({ path, package: externalOwner })
      continue
    }

    if (matchedExternalTargets.length > 0) {
      continue
    }

    if (
      repositoryOnlyFiles.has(path) ||
      repositoryOnlyPrefixes.some((prefix) => path.startsWith(prefix))
    ) {
      repositoryFiles.push(path)
      continue
    }

    outsideWorkspaceFiles.push(path)
  }

  return {
    directPackages: [...directPackages].sort(),
    externalTargets: [...selectedExternalTargets].sort(),
    packageFiles,
    workspaceGlobalFiles,
    documentationFiles,
    repositoryFiles,
    outsideWorkspaceFiles,
  }
}

function pnpmProjects(filters) {
  if (filters.length === 0) return []
  const args = filters.flatMap((filter) => ["--filter", filter])
  const listed = parseJsonList(run("pnpm", [...args, "--depth", "-1", "list", "--json"]))
  const known = new Map(nonMobileProjects().map((project) => [project.name, project]))
  return listed
    .map(({ name }) => known.get(name))
    .filter(Boolean)
    .sort((a, b) => a.path.localeCompare(b.path))
}

function declaredTask(project, script) {
  const command = project.manifest.scripts?.[script]
  if (script === "typecheck" && command === project.manifest.scripts?.build) return undefined
  return command ? { package: project.name, path: project.path, script, command } : undefined
}

export function packageTasks(projects, script) {
  return projects.map((project) => declaredTask(project, script)).filter(Boolean)
}

const hasAny = (set, names) => names.some((name) => set.has(name))

export function capabilitiesFor(
  { affectedPackages, externalTargets, repositoryFiles },
  { selectAll, failOpenAll },
) {
  const affected = new Set(affectedPackages)
  const external = new Set(externalTargets)
  const selected = (...names) => selectAll || hasAny(affected, names)

  const capabilities = {
    packageTasks: false,
    repoChecks: affected.size > 0 || external.size > 0 || repositoryFiles.length > 0 || selectAll,
    postgres: selected(capabilityOwners.postgres),
    launchCampaign: selected(capabilityOwners.launchCampaign),
    sandboxSdk: selected(capabilityOwners.sandboxSdk),
    sandboxFpc: selected(capabilityOwners.sandboxFpc),
    sandboxE2e: selected(capabilityOwners.sandboxE2e),
    sandboxFrontCore: selected(capabilityOwners.sandboxFrontCore),
    driftPaylink: selected(capabilityOwners.driftPaylink),
    mobileUnit: external.has("mobile") || selected(capabilityOwners.mobileUnit),
    mobileNative: failOpenAll || external.has("mobile-native"),
    iac: failOpenAll || external.has("iac"),
    desktop: failOpenAll || external.has("desktop"),
  }
  capabilities.sandbox = Object.entries(capabilities).some(
    ([name, enabled]) => name.startsWith("sandbox") && name !== "sandbox" && enabled,
  )
  return capabilities
}

export function createPlan(
  { base, workingTree, files, all = false } = {},
  { projects = nonMobileProjects(), selectProjects = pnpmProjects } = {},
) {
  assertNamedPackagesExist(projects)
  const filesChanged = changedFiles({ base, workingTree, files })
  const classification = classifyFiles(filesChanged, projects)
  // Unknown non-documentation input is never silently ignored. It may be a new package boundary
  // or build input the planner has not learned yet, so select the full graph until it is modeled.
  const failOpenAll = all || classification.outsideWorkspaceFiles.length > 0
  const selectAll = failOpenAll || classification.workspaceGlobalFiles.length > 0

  const affected = selectAll
    ? projects
    : selectProjects(classification.directPackages.map((name) => `...${name}`))
  const taskOwners = affected.filter(({ manifest }) =>
    ["build", "test", "typecheck"].some((task) => manifest.scripts?.[task]),
  )
  const buildClosure = selectAll
    ? projects
    : selectProjects(taskOwners.map(({ name }) => `${name}...`))

  const partialPlan = {
    version: 3,
    source: {
      base: base ?? null,
      workingTree: workingTree ?? (!base && (files?.length ?? 0) === 0),
      all,
    },
    changedFiles: filesChanged,
    workspaceGlobalFiles: classification.workspaceGlobalFiles,
    documentationFiles: classification.documentationFiles,
    repositoryFiles: classification.repositoryFiles,
    outsideWorkspaceFiles: classification.outsideWorkspaceFiles,
    externalTargets: classification.externalTargets,
    packageFiles: classification.packageFiles,
    directPackages: classification.directPackages,
    affectedPackages: affected.map(({ name }) => name),
    buildPackages: buildClosure.map(({ name }) => name),
    tasks: {
      build: packageTasks(buildClosure, "build"),
      test: packageTasks(affected, "test"),
      typecheck: packageTasks(affected, "typecheck"),
    },
  }
  const plan = {
    ...partialPlan,
    capabilities: capabilitiesFor(partialPlan, { selectAll, failOpenAll }),
    requirements: {
      oxide: partialPlan.buildPackages.includes(requiredPackages.oxide),
      contractArtifacts: partialPlan.buildPackages.includes(requiredPackages.contractArtifacts),
    },
  }
  plan.capabilities.packageTasks = Object.values(plan.tasks).some((tasks) => tasks.length > 0)
  return plan
}

function usage() {
  return `Usage: node scripts/ci-plan.mjs [options]

Options:
  --base <ref>       Plan committed changes since the merge-base with ref.
  --working-tree     Also include staged, unstaged and untracked files.
  --file <path>      Add an explicit changed file (repeatable; useful for tests).
  --all              Fail open to the complete non-mobile graph.
  --json             Emit the complete machine-readable plan.
  --help             Show this help.

With no --base or --file, the planner reads the working tree.`
}

export function parseArgs(argv) {
  const options = { files: [], json: false, all: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--base" || arg === "--file") {
      const value = argv[++index]
      if (!value) throw new Error(`${arg} requires a value`)
      if (arg === "--base") options.base = value
      else options.files.push(value)
    } else if (arg === "--working-tree") options.workingTree = true
    else if (arg === "--all") options.all = true
    else if (arg === "--json") options.json = true
    else if (arg === "--help") options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!options.base && options.files.length === 0 && options.workingTree === undefined) {
    options.workingTree = true
  }
  return options
}

function printSummary(plan) {
  const sources = []
  if (plan.source.base) sources.push(`since ${plan.source.base}`)
  if (plan.source.workingTree) sources.push("working tree")
  if (sources.length === 0) sources.push("explicit files")
  console.log(`CI package plan (${sources.join(" + ")})`)
  console.log(`changed files: ${plan.changedFiles.length}`)
  console.log(`direct packages: ${plan.directPackages.join(", ") || "none"}`)
  console.log(`affected packages: ${plan.affectedPackages.join(", ") || "none"}`)
  console.log(`build closure: ${plan.buildPackages.join(", ") || "none"}`)
  console.log(
    `declared tasks: ${plan.tasks.build.length} build, ${plan.tasks.test.length} test, ${plan.tasks.typecheck.length} typecheck`,
  )
  if (plan.workspaceGlobalFiles.length > 0) {
    console.log(`workspace-global inputs: ${plan.workspaceGlobalFiles.join(", ")}`)
  }
  if (plan.repositoryFiles.length > 0) {
    console.log(`repository-only inputs: ${plan.repositoryFiles.join(", ")}`)
  }
  if (plan.outsideWorkspaceFiles.length > 0) {
    console.log(`outside package graph: ${plan.outsideWorkspaceFiles.join(", ")}`)
  }
  const capabilities = Object.entries(plan.capabilities)
    .filter(([, enabled]) => enabled)
    .map(([name]) => name)
  console.log(`capabilities: ${capabilities.join(", ") || "none"}`)
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  const plan = createPlan(options)
  if (options.json) console.log(JSON.stringify(plan))
  else printSummary(plan)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(`ci-plan: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
