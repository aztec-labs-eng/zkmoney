#!/usr/bin/env node

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, extname, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import {
  aztecPinErrors,
  aztecRelease,
  layeringErrors,
  listedTestFiles,
  membershipErrors,
  strictnessErrors,
} from "./rules.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const packageRoot = resolve(repoRoot, "packages")
const sourceExtensions = new Set([".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"])
const ignoredDirectories = new Set([
  ".git",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "target",
])
const ignoredGeneratedRoots = new Set([
  // Compiled inside the pinned v5 checkout, against that checkout's packages, not this workspace's.
  resolve(packageRoot, "generation-v5/adapter"),
  resolve(packageRoot, "generation-v5/.source"),
])

// Package directories under packages/ that hold a package.json but stay out of the workspace.
const nonMembers = new Map([
  ["packages/web-wallet-desktop", "the Electron launcher, with its own npm lockfile"],
  ["packages/contracts/nix/aztec-toolchain", "the Nix build's npm toolchain lock"],
  ["packages/tooling/sandbox-env/oxide-relayer", "the sandbox relayer's config and state, not code"],
])
// Packages whose compiler options do not yet include tsconfig.strict.json's checks.
const strictnessExempt = new Map([
  ["@obsidion/contracts", "generated artifacts"],
  ["@obsidion/deployctl", "type-stripped scripts"],
  ["@obsidion/docs", "static site"],
  ["@obsidion/marketing-web", "static site"],
  ["@obsidion/web-ds", "design system"],
  ["local-pr-review", "CommonJS VS Code extension"],
])

const normalizePath = (path) => path.split(sep).join("/")

function isWithin(directory, path) {
  const rel = relative(directory, path)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`))
}

function workspacePackages() {
  const raw = execFileSync("pnpm", ["-r", "--depth", "-1", "list", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })
  return JSON.parse(raw)
    .filter(({ name, path }) => name && path)
    .map(({ name, path }) => {
      const root = resolve(path)
      const manifestPath = resolve(root, "package.json")
      return { name, root, manifest: JSON.parse(readFileSync(manifestPath, "utf8")) }
    })
}

function sourceFiles(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue
      const path = resolve(directory, entry.name)
      if (entry.isDirectory() && ignoredGeneratedRoots.has(path)) continue
      if (entry.isDirectory()) visit(path)
      else if (sourceExtensions.has(extname(entry.name))) files.push(path)
    }
  }
  visit(root)
  return files
}

function importSpecifiers(path) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const imports = []
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      imports.push(node.moduleReference.expression.text)
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      imports.push(node.argument.literal.text)
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      imports.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return imports
}

function declaredDependencies(manifest) {
  return new Set(
    Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    }),
  )
}

function findCycles(packages, dependenciesByName) {
  const packageNames = new Set(packages.map(({ name }) => name))
  const visiting = new Set()
  const visited = new Set()
  const stack = []
  const cycles = []
  const visit = (name) => {
    if (visiting.has(name)) {
      const start = stack.indexOf(name)
      cycles.push([...stack.slice(start), name])
      return
    }
    if (visited.has(name)) return
    visiting.add(name)
    stack.push(name)
    for (const dependency of dependenciesByName.get(name) ?? []) {
      if (packageNames.has(dependency)) visit(dependency)
    }
    stack.pop()
    visiting.delete(name)
    visited.add(name)
  }
  for (const { name } of packages) visit(name)
  return cycles
}

function reaches(start, target, dependenciesByName, seen = new Set()) {
  if (start === target) return true
  if (seen.has(start)) return false
  seen.add(start)
  for (const dependency of dependenciesByName.get(start) ?? []) {
    if (reaches(dependency, target, dependenciesByName, seen)) return true
  }
  return false
}

const allPackages = workspacePackages()
const packages = allPackages.filter(
  ({ root }) => root === packageRoot || root.startsWith(`${packageRoot}${sep}`),
)
const packagesByRoot = [...packages].sort((a, b) => b.root.length - a.root.length)
const packagesByName = new Map(packages.map((entry) => [entry.name, entry]))
// Product packages are the audit surface, but every root-workspace package is a valid import
// target. In particular, vendored @oxide/* packages live outside packages/ and must not become
// invisible merely because we deliberately do not enforce Obsidion conventions inside them.
const importTargets = allPackages.filter(({ root }) => root !== repoRoot)
const importTargetsByName = new Map(importTargets.map((entry) => [entry.name, entry]))
const importTargetsByRoot = [...importTargets].sort((a, b) => b.root.length - a.root.length)
const workspaceNames = [...importTargetsByName.keys()].sort((a, b) => b.length - a.length)
const dependenciesByName = new Map(
  packages.map(({ name, manifest }) => [name, declaredDependencies(manifest)]),
)
const errors = []

// An uninitialized vendor/oxide submodule removes every @oxide/* package from pnpm's workspace
// inventory. Failing closed here keeps the import audit from silently treating those imports as
// third-party packages and makes the required repository check prove that its Oxide targets exist.
const declaredOxidePackages = new Set(
  [...dependenciesByName.values()]
    .flatMap((dependencies) => [...dependencies])
    .filter((dependency) => dependency.startsWith("@oxide/")),
)
for (const name of [...declaredOxidePackages].sort()) {
  if (!importTargetsByName.has(name)) {
    errors.push(`missing Oxide workspace target: ${name} (initialize vendor/oxide)`)
  }
}

const duplicateNames = allPackages
  .map(({ name }) => name)
  .filter((name, index, names) => names.indexOf(name) !== index)
for (const name of new Set(duplicateNames)) errors.push(`duplicate workspace package name: ${name}`)

for (const cycle of findCycles(packages, dependenciesByName)) {
  errors.push(`workspace dependency cycle: ${cycle.join(" -> ")}`)
}

for (const { name, root, manifest } of packages) {
  const declared = dependenciesByName.get(name)
  for (const task of ["build", "prebuild", "postbuild", "test", "pretest", "typecheck"]) {
    const command = manifest.scripts?.[task]
    if (
      command &&
      /pnpm\s+(?:--filter|--prefix|--dir|-C|-r|--recursive|recursive|-w|--workspace-root)\b/.test(
        command,
      )
    ) {
      errors.push(`${name} ${task} orchestrates another package: ${command}`)
    }
  }

  for (const path of sourceFiles(root)) {
    const owner = packagesByRoot.find(
      (candidate) => path === candidate.root || path.startsWith(`${candidate.root}${sep}`),
    )
    if (owner?.name !== name) continue
    for (const specifier of importSpecifiers(path)) {
      let target
      if (specifier.startsWith(".")) {
        const targetPath = resolve(dirname(path), specifier)
        target = importTargetsByRoot.find(
          (candidate) =>
            targetPath === candidate.root || targetPath.startsWith(`${candidate.root}${sep}`),
        )
        if (!target) {
          const targetDescription = isWithin(repoRoot, targetPath)
            ? normalizePath(relative(repoRoot, targetPath))
            : targetPath
          errors.push(
            `${normalizePath(relative(repoRoot, path))} imports unowned path ${targetDescription}`,
          )
          continue
        }
      } else {
        const targetName = workspaceNames.find(
          (candidate) => specifier === candidate || specifier.startsWith(`${candidate}/`),
        )
        target = targetName ? importTargetsByName.get(targetName) : undefined
      }
      if (target && target.name !== name && !declared.has(target.name)) {
        errors.push(
          `${relative(repoRoot, path)} imports ${target.name} without declaring it in ${relative(
            repoRoot,
            resolve(root, "package.json"),
          )}`,
        )
      }
    }
  }

  const hasOxideDependency = [...declared].some((dependency) => dependency.startsWith("@oxide/"))
  if (hasOxideDependency && !reaches(name, "@obsidion/oxide-build", dependenciesByName)) {
    errors.push(`${name} imports @oxide/* but its dependency closure lacks @obsidion/oxide-build`)
  }
}

errors.push(...layeringErrors(dependenciesByName))

const tracked = execFileSync("git", ["ls-files", "--", "packages"], { cwd: repoRoot, encoding: "utf8" })
  .split("\n")
  .filter((file) => /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/.test(file))
errors.push(
  ...membershipErrors(
    tracked,
    packages.map(({ root }) => normalizePath(relative(repoRoot, root))),
    nonMembers,
  ),
)

const release = aztecRelease(JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")))
if (!release) errors.push("the root update-versions script names no --newVersion")
else
  for (const file of tracked.filter((file) => file.endsWith("/package.json")))
    errors.push(...aztecPinErrors(file, JSON.parse(readFileSync(resolve(repoRoot, file), "utf8")), release))

for (const { name, manifest } of packages)
  for (const file of listedTestFiles(manifest.scripts?.test))
    errors.push(`${name} test names ${file}: collect tests by a directory or filename pattern`)

function compilerOptions(root) {
  const path = resolve(root, "tsconfig.json")
  if (!existsSync(path)) return undefined
  const { config } = ts.readConfigFile(path, ts.sys.readFile)
  return ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, path).options
}
errors.push(
  ...strictnessErrors(
    new Map(packages.map(({ name, root }) => [name, compilerOptions(root)])),
    strictnessExempt,
  ),
)

if (!existsSync(resolve(repoRoot, "test/fixtures/mskPrfParity.json"))) {
  errors.push("shared MSK parity fixture is missing from test/fixtures")
}

if (errors.length > 0) {
  console.error(`Package graph check failed (${errors.length}):`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log(`Package graph check passed for ${packages.length} workspace packages.`)
